// @ts-check
/**
 * Helpers shared by the Node adapters (spec/v0.3.md 14): paths, the generic 500, install-once,
 * the 64 KiB body read, writing a Web Response to a Node response, and the proxy rules for the
 * client address. Not a public entry point.
 *
 * Every adapter turns the host framework's request into a Web `Request` and calls
 * `app.handle(request, { ip, https, country })`, the YuzuApp interface of spec 14.1. So the
 * routing, the 64 KiB cut (fromWebRequest, 6.1), the headers and cookies behave alike everywhere.
 */

import { inetPton, phpValidateIp } from '../support/inet.js';
import { MAX_BODY_BYTES } from '../http/request.js';

/**
 * The part of YuzuApp (spec 14.1) the adapters use. `publicPath`/`adminPath` are read when the
 * app exposes them; adapter options win.
 * @typedef {object} YuzuAppLike
 * @property {(request: Request, info: { ip: string, https: boolean, country?: string|null }) => Promise<Response>} handle
 * @property {() => Promise<number>} [install]
 * @property {(opts?: { budgetSeconds?: number, crawl?: boolean, recrawlDays?: number }) => Promise<object>} [scheduled]
 * @property {() => Promise<void>} [close]
 * @property {string} [publicPath]
 * @property {string} [adminPath]
 * @property {{ log?: (level: 'error'|'warn'|'info', message: string) => void }} [runtime]
 */

/** @typedef {(level: 'error'|'warn'|'info', message: string) => void} Log */

/**
 * @typedef {object} PathOptions
 * @property {string} [publicPath] default: app.publicPath, else '/yuzu/'
 * @property {string} [adminPath] default: app.adminPath, else '/yuzu-admin/'
 */

/**
 * @typedef {object} YuzuPaths
 * @property {string} publicPath '/yuzu/'
 * @property {string} adminPath '/yuzu-admin/'
 * @property {string} adminBare '/yuzu-admin'
 */

/**
 * '/' + path without surrounding slashes + '/'.
 * @param {unknown} p
 * @param {string} fallback
 * @returns {string}
 */
export function normalisePath(p, fallback) {
  const s = typeof p === 'string' && p.trim() !== '' ? p.trim() : fallback;
  const inner = s.replace(/^\/+|\/+$/g, '');
  return inner === '' ? '/' : '/' + inner + '/';
}

/**
 * @param {YuzuAppLike} app
 * @param {PathOptions} [opts]
 * @returns {YuzuPaths}
 */
export function yuzuPaths(app, opts = {}) {
  const publicPath = normalisePath(opts.publicPath ?? app.publicPath, '/yuzu/');
  const adminPath = normalisePath(opts.adminPath ?? app.adminPath, '/yuzu-admin/');
  return { publicPath, adminPath, adminBare: adminPath.length > 1 ? adminPath.slice(0, -1) : adminPath };
}

/**
 * Whether a raw URL path belongs to Yuzu: under the public or admin path, or the bare admin path
 * (which Yuzu answers with a 301 to the slashed one).
 * @param {string} pathname
 * @param {YuzuPaths} paths
 * @returns {boolean}
 */
export function isYuzuPath(pathname, paths) {
  return pathname.startsWith(paths.publicPath) || pathname.startsWith(paths.adminPath) || pathname === paths.adminBare;
}

/**
 * The raw path of a request target ("/a/b?x" → "/a/b"; an absolute-form target → its path).
 * @param {string} target
 * @returns {string}
 */
export function targetPath(target) {
  let t = target;
  const q = t.search(/[?#]/);
  if (q !== -1) {
    t = t.slice(0, q);
  }
  const scheme = t.indexOf('://');
  if (scheme !== -1 && !t.startsWith('/')) {
    const slash = t.indexOf('/', scheme + 3);
    t = slash === -1 ? '/' : t.slice(slash);
  }
  return t;
}

/**
 * The logger: the app's runtime log when it has one, else console.error with "Yuzu: ".
 * @param {YuzuAppLike} app
 * @param {Log} [log]
 * @returns {Log}
 */
export function loggerFor(app, log) {
  if (log) {
    return log;
  }
  const runtimeLog = app.runtime?.log;
  if (typeof runtimeLog === 'function') {
    return (level, message) => runtimeLog.call(app.runtime, level, message);
  }
  return (level, message) => console.error(String(message).startsWith('Yuzu') ? message : 'Yuzu: ' + message);
}

/** Messages of the generic 500 (PHP: Support\Messages 'server_error' en; AdminApi::MESSAGES). */
const SERVER_ERROR_PUBLIC = 'Something went wrong. Please try again.';
const SERVER_ERROR_ADMIN = 'Something went wrong on the server. Try again.';

/**
 * The generic 500 an adapter answers when the app throws (spec 19 item 39): the PHP API's body
 * and headers, never the error's text.
 * @param {boolean} admin
 * @returns {Response}
 */
export function serverError(admin) {
  return new Response(JSON.stringify({ ok: false, error: 'server_error', message: admin ? SERVER_ERROR_ADMIN : SERVER_ERROR_PUBLIC }), {
    status: 500,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    },
  });
}

/** @type {WeakMap<object, Promise<void>>} */
const installs = new WeakMap();

/**
 * Runs app.install() once per app (shared by every adapter on it); a failed run is retried on the
 * next request. A no-op when the app has no install().
 * @param {YuzuAppLike} app
 * @returns {Promise<void>}
 */
export function installOnce(app) {
  if (typeof app.install !== 'function') {
    return Promise.resolve();
  }
  let p = installs.get(app);
  if (p === undefined) {
    p = Promise.resolve()
      .then(() => /** @type {() => Promise<number>} */ (app.install).call(app))
      .then(() => undefined);
    p.catch(() => installs.delete(app));
    installs.set(app, p);
  }
  return p;
}

/**
 * Calls app.handle() after install-once; a throw becomes the generic 500 and one log line with
 * the error's class (never its message, which may carry request data).
 * @param {YuzuAppLike} app
 * @param {Request} request
 * @param {{ ip: string, https: boolean, country?: string|null }} info
 * @param {YuzuPaths} paths
 * @param {Log} log
 * @param {{ install?: boolean }} [opts]
 * @returns {Promise<Response>}
 */
export async function callApp(app, request, info, paths, log, opts = {}) {
  try {
    if (opts.install !== false) {
      await installOnce(app);
    }
    const response = await app.handle(request, info);
    if (!(response instanceof Response)) {
      throw new TypeError('handle() did not return a Response');
    }
    return response;
  } catch (e) {
    log('error', 'request failed (' + (e instanceof Error ? e.name : typeof e) + ')');
    const path = targetPath(request.url.replace(/^[a-z]+:\/\/[^/]*/i, ''));
    return serverError(path.startsWith(paths.adminPath) || path === paths.adminBare);
  }
}

/** How much of an over-long body is read and dropped before the connection is closed instead. */
export const DISCARD_LIMIT = 1_048_576;

/**
 * Reads a Node request body, keeping the first `cap` bytes (64 KiB, spec 6.1). The rest is read
 * and dropped as it arrives (never buffered), up to `discardLimit` more bytes, so the connection
 * can be reused; past that it resolves early and the connection is closed after the response
 * (lingerIfUnread). Resolves when the body ends or that limit is reached.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [cap]
 * @param {number} [discardLimit]
 * @returns {Promise<Uint8Array>}
 */
export function readNodeBody(req, cap = MAX_BODY_BYTES, discardLimit = DISCARD_LIMIT) {
  return new Promise((resolve, reject) => {
    if (req.readableEnded) {
      resolve(new Uint8Array(0));
      return;
    }
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let dropped = 0;
    let done = false;
    const finish = () => {
      if (done) {
        return;
      }
      done = true;
      req.off('data', onData);
      req.off('end', finish);
      req.off('error', onError);
      req.on('error', () => {}); // the rest of an abandoned body may fail; nothing waits for it
      const out = new Uint8Array(size);
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.length;
      }
      resolve(out);
    };
    /** @param {Buffer} chunk */
    const onData = (chunk) => {
      const room = cap - size;
      if (room <= 0) {
        dropped += chunk.length;
        if (dropped > discardLimit) {
          finish();
        }
        return;
      }
      const take = Math.min(room, chunk.length);
      chunks.push(take === chunk.length ? chunk : chunk.subarray(0, take));
      size += take;
      dropped += chunk.length - take;
    };
    /** @param {Error} e */
    const onError = (e) => {
      if (!done) {
        done = true;
        reject(e);
      }
    };
    req.on('data', onData);
    req.on('end', finish);
    req.on('error', onError);
  });
}

/** How long the rest of an abandoned body is read and dropped after the response (lingering close). */
export const LINGER_MS = 2000;

/**
 * When the request body was left unread (longer than the 64 KiB kept plus DISCARD_LIMIT): once
 * the response is sent, the server half-closes the connection, keeps reading and dropping what
 * the client still sends for up to LINGER_MS, then closes it. Closing at once would make the
 * client see a reset instead of the answer; reading it all would let anyone stream forever.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export function lingerIfUnread(req, res) {
  if (req.complete) {
    return;
  }
  res.once('finish', () => {
    const socket = req.socket;
    if (req.complete || socket.destroyed) {
      return;
    }
    req.on('error', () => {});
    req.resume();
    socket.resume();
    socket.end();
    const timer = setTimeout(() => socket.destroy(), LINGER_MS);
    timer.unref?.();
    socket.once('close', () => clearTimeout(timer));
    req.once('end', () => {
      clearTimeout(timer);
      socket.destroy();
    });
  });
}

/**
 * Headers from Node's rawHeaders, every value appended (Headers joins repeats as fetch does:
 * ", ", and "; " for cookie).
 * @param {string[]} raw
 * @returns {Headers}
 */
export function headersFromRaw(raw) {
  const headers = new Headers();
  for (let i = 0; i + 1 < raw.length; i += 2) {
    try {
      headers.append(raw[i], raw[i + 1]);
    } catch {
      // a name or value fetch refuses (Node's parser lets very few through): dropped
    }
  }
  return headers;
}

/**
 * A Host header value safe to put in a URL, else 'localhost'.
 * @param {string|undefined} host
 * @returns {string}
 */
export function urlHost(host) {
  return typeof host === 'string' && /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.\-_]+)(:[0-9]{1,5})?$/.test(host) ? host : 'localhost';
}

/**
 * Builds the Web Request for a Node request.
 * @param {{ method: string, target: string, rawHeaders: string[], https: boolean, body: Uint8Array|null }} r
 * @returns {Request}
 */
export function webRequest(r) {
  const headers = headersFromRaw(r.rawHeaders);
  const base = (r.https ? 'https://' : 'http://') + urlHost(headers.get('host') ?? undefined);
  let target = r.target;
  if (!target.startsWith('/')) {
    // absolute-form ("http://host/path?q") keeps its path and query; anything else ("*") is "/"
    const m = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(\/[^#]*)?/i.exec(target);
    target = m ? (m[1] ?? '/') : '/';
  }
  const method = r.method.toUpperCase();
  /** @type {RequestInit} */
  const init = { method, headers };
  if (method !== 'GET' && method !== 'HEAD' && r.body !== null) {
    init.body = /** @type {Uint8Array<ArrayBuffer>} */ (r.body);
  }
  return new Request(base + target, init);
}

/**
 * Writes a Web Response to a Node ServerResponse: status, every header as given (each Set-Cookie
 * separately), and the body (none for HEAD).
 * @param {import('node:http').ServerResponse} res
 * @param {Response} response
 * @param {string} method
 * @returns {Promise<void>}
 */
export async function writeNodeResponse(res, response, method) {
  const body = method.toUpperCase() === 'HEAD' || response.body === null ? null : Buffer.from(await response.arrayBuffer());
  /** @type {Record<string, string|string[]>} */
  const headers = {};
  for (const [name, value] of response.headers) {
    if (name !== 'set-cookie') {
      headers[name] = value;
    }
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) {
    headers['set-cookie'] = cookies;
  }
  if (body !== null && headers['content-length'] === undefined) {
    headers['content-length'] = String(body.length);
  }
  res.writeHead(response.status, headers);
  res.end(body ?? undefined);
}

// ---------------------------------------------------------------------------------- proxies

/**
 * Who may set X-Forwarded-For / the IP header:
 * - false (default): nobody; the client address is the socket's.
 * - true: the peer that connected (one hop). Only for a server that can be reached through the
 *   proxy alone (bound to 127.0.0.1 or a private network behind it).
 * - a list of addresses and CIDR ranges of your own proxies, e.g. ['127.0.0.1', '10.0.0.0/8']:
 *   the right-most X-Forwarded-For entries that are trusted proxies are skipped, and the first
 *   one that isn't is the client. Never list '0.0.0.0/0' or '::/0' (that trusts everyone, and
 *   a visitor could pick their own address to dodge rate limits).
 * - a function (ip) => boolean deciding per address.
 * @typedef {boolean | string[] | ((ip: string) => boolean)} TrustProxy
 */

/**
 * @param {string} cidr "10.0.0.0/8", "::1", "fd00::/8"
 * @returns {((packed: Uint8Array) => boolean)|null}
 */
function cidrMatcher(cidr) {
  const [addr, bitsText] = String(cidr).trim().split('/');
  const net = inetPton(addr);
  if (net === null) {
    return null;
  }
  const max = net.length * 8;
  const bits = bitsText === undefined ? max : Number(bitsText);
  if (!Number.isInteger(bits) || bits < 0 || bits > max || (bitsText !== undefined && !/^[0-9]{1,3}$/.test(bitsText))) {
    return null;
  }
  return (packed) => {
    if (packed.length !== net.length) {
      return false;
    }
    let left = bits;
    for (let i = 0; i < net.length && left > 0; i++, left -= 8) {
      const mask = left >= 8 ? 0xff : (0xff << (8 - left)) & 0xff;
      if ((packed[i] & mask) !== (net[i] & mask)) {
        return false;
      }
    }
    return true;
  };
}

/**
 * The address as bytes, with an IPv4-mapped IPv6 address turned into IPv4.
 * @param {string} ip
 * @returns {Uint8Array|null}
 */
function packedIp(ip) {
  const p = inetPton(ip.replace(/^\[|\]$/g, ''));
  if (p !== null && p.length === 16 && p.subarray(0, 10).every((b) => b === 0) && p[10] === 0xff && p[11] === 0xff) {
    return p.subarray(12);
  }
  return p;
}

/**
 * @param {TrustProxy|undefined} trust
 * @returns {{ peer: (ip: string) => boolean, hop: ((ip: string) => boolean)|null }}
 *   peer: whether the connecting peer is a trusted proxy; hop: whether an X-Forwarded-For entry is
 *   (null = take the right-most entry, the `true` mode)
 */
export function proxyTrust(trust) {
  if (trust === true) {
    return { peer: () => true, hop: null };
  }
  if (typeof trust === 'function') {
    return { peer: trust, hop: trust };
  }
  if (Array.isArray(trust)) {
    const matchers = trust.map((c) => {
      const m = cidrMatcher(c);
      if (m === null) {
        throw new TypeError('Yuzu: trustProxy has an invalid address or range: ' + JSON.stringify(String(c)));
      }
      return m;
    });
    /** @param {string} ip */
    const test = (ip) => {
      const p = packedIp(ip);
      return p !== null && matchers.some((m) => m(p));
    };
    return { peer: test, hop: test };
  }
  return { peer: () => false, hop: null };
}

/**
 * The client address and scheme for a Node request (spec 14.2).
 * @param {{ socketIp: string, encrypted: boolean, headers: import('node:http').IncomingHttpHeaders }} r
 * @param {{ trustProxy?: TrustProxy, ipHeader?: string }} opts
 * @returns {{ ip: string, https: boolean }}
 */
export function clientInfo(r, opts) {
  const trust = proxyTrust(opts.trustProxy);
  const socketIp = r.socketIp || '0.0.0.0';
  const fromProxy = opts.trustProxy !== undefined && opts.trustProxy !== false && trust.peer(socketIp);
  let ip = socketIp;
  let https = r.encrypted;

  if (opts.ipHeader) {
    // A header your proxy sets (and overwrites), e.g. cf-connecting-ip. Honoured unless trustProxy
    // lists proxies and this peer isn't one of them.
    const listed = opts.trustProxy !== undefined && opts.trustProxy !== false && opts.trustProxy !== true;
    if (!listed || fromProxy) {
      const raw = r.headers[opts.ipHeader.toLowerCase()];
      const value = (Array.isArray(raw) ? raw[raw.length - 1] : raw ?? '').trim();
      if (value !== '' && phpValidateIp(value) !== null) {
        ip = value;
      }
    }
  } else if (fromProxy) {
    const raw = r.headers['x-forwarded-for'];
    const entries = (Array.isArray(raw) ? raw.join(',') : raw ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '');
    if (trust.hop === null) {
      const last = entries[entries.length - 1];
      if (last !== undefined && phpValidateIp(last) !== null) {
        ip = last;
      }
    } else {
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        if (phpValidateIp(e) === null) {
          break; // garbage: stop at the last good address
        }
        ip = e;
        if (!trust.hop(e)) {
          break;
        }
      }
    }
  }
  if (fromProxy) {
    const raw = r.headers['x-forwarded-proto'];
    const proto = (Array.isArray(raw) ? raw.join(',') : raw ?? '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s !== '');
    if (proto.length > 0) {
      https = r.encrypted || proto[proto.length - 1] === 'https';
    }
  }
  return { ip, https };
}

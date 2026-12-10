// @ts-check
/**
 * Outgoing HTTP for Node (port of Http\CurlTransport, spec/v0.3.md 5.2), over node:http and
 * node:https with no agent, no proxy and no redirect handling.
 *
 * The connection is opened by this module, not by node:http: it resolves the host (or takes the
 * pinned addresses), opens the TCP socket, checks the connected address and only then starts TLS
 * and hands the socket to node:http. So with `pin` or `checkIp` a refused address never sees a
 * byte, not even a TLS ClientHello (stricter than PHP before 8.4, invariant 7).
 *
 * Rules (each one tested in test/runtime-node.test.js):
 * - http and https only; certificates verified (Node's defaults, never rejectUnauthorized: false);
 *   SNI and Host are the URL's host name even when the address is pinned.
 * - No redirects: a 3xx comes back with its `location` header.
 * - No proxy: neither HTTPS_PROXY nor NODE_USE_ENV_PROXY applies (no agent is used).
 * - `accept-encoding: gzip, deflate` (unless the caller sets it); gzip and deflate (zlib or raw)
 *   are decoded; another content encoding fails as cURL error 61.
 * - GET: the decoded body is cut at `maxBytes` (default 2,000,000) and the transfer aborted, as
 *   cURL's write callback does; the cut body comes back with the status and no error. POST: the
 *   body is capped too (`maxBytes`, default 8,000,000), a memory guard PHP doesn't have.
 * - `bytes` (the decoded body as bytes) is set on GET responses, for the crawler (N3).
 * - Errors use cURL's numbers ("cURL error 28"), so both cores log and store the same text.
 * - Headers: lower-case names, trimmed values; repeats joined with ", ", except X-Robots-Tag,
 *   joined with "\n" as CurlTransport does (each line can name its own bot).
 */

import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { lookup as dnsLookup } from 'node:dns/promises';
import { inetNtop, inetPton } from '../../support/inet.js';
import { DEFAULT_MAX_BYTES, noResponse } from '../../http/transport.js';

/** @typedef {import('../../http/transport.js').OutRequest} OutRequest */
/** @typedef {import('../../http/transport.js').OutResponse} OutResponse */
/** @typedef {OutResponse & { bytes?: Uint8Array }} NodeOutResponse */

/** POST responses are capped here unless the request sets maxBytes (not in PHP: a memory guard). */
export const POST_MAX_BYTES = 8_000_000;

/** cURL error numbers used in `error` (curl/curl.h). */
export const CURL = Object.freeze({
  UNSUPPORTED_PROTOCOL: 1,
  URL_MALFORMAT: 3,
  COULDNT_RESOLVE_HOST: 6,
  COULDNT_CONNECT: 7,
  OPERATION_TIMEDOUT: 28,
  SSL_CONNECT_ERROR: 35,
  GOT_NOTHING: 52,
  SEND_ERROR: 55,
  RECV_ERROR: 56,
  PEER_FAILED_VERIFICATION: 60,
  BAD_CONTENT_ENCODING: 61,
});

/** A refused connected address (spec 5.2). */
export const ADDRESS_NOT_ALLOWED = 'address not allowed';

/**
 * @typedef {object} NodeTransportOptions
 * @property {string|Buffer|Array<string|Buffer>} [ca] extra trusted CA certificates (added to Node's
 *   bundled roots, which stay trusted). For a private CA or a test server; verification stays on.
 * @property {(host: string) => Promise<string[]>} [lookup] how unpinned host names are resolved
 *   (default: the system resolver, all addresses, as cURL does)
 */

/** @param {number} n */
function curlError(n) {
  return 'cURL error ' + n;
}

/**
 * Raised inside a send to end it with a given OutResponse error.
 */
class SendFailure extends Error {
  /**
   * @param {string} error
   * @param {boolean} [timedOut]
   */
  constructor(error, timedOut = false) {
    super(error);
    this.name = 'SendFailure';
    /** @type {string} */
    this.error = error;
    /** @type {boolean} */
    this.timedOut = timedOut;
  }
}

/**
 * Parses CURLOPT_RESOLVE entries: "host:port:addr[,addr…]", IPv6 addresses in brackets.
 * Unreadable addresses are skipped; an entry with no readable address pins nothing for its host.
 * @param {string[]} pin
 * @returns {{ map: Map<string, string[]>, all: Uint8Array[] }} "host:port" (lower-case host) → addresses
 */
export function parsePins(pin) {
  /** @type {Map<string, string[]>} */
  const map = new Map();
  /** @type {Uint8Array[]} */
  const all = [];
  for (const entry of pin) {
    const s = String(entry);
    const first = s.indexOf(':');
    const second = first === -1 ? -1 : s.indexOf(':', first + 1);
    if (second === -1) {
      continue;
    }
    const host = s.slice(0, first).toLowerCase().replace(/^\[|\]$/g, '');
    const port = s.slice(first + 1, second);
    /** @type {string[]} */
    const addrs = [];
    for (const raw of s.slice(second + 1).split(',')) {
      const packed = inetPton(raw.trim().replace(/^\[|\]$/g, ''));
      if (packed !== null) {
        all.push(packed);
        addrs.push(/** @type {string} */ (inetNtop(packed)));
      }
    }
    if (addrs.length > 0) {
      const key = host + ':' + port;
      map.set(key, [...(map.get(key) ?? []), ...addrs]);
    }
  }
  return { map, all };
}

/**
 * The check for the connected address (CurlTransport::addressGuard): null when neither `pin` nor
 * `checkIp` is given. A pin list with no readable address allows nothing.
 * @param {OutRequest} req
 * @param {Uint8Array[]} pinned
 * @returns {((ip: string) => boolean)|null}
 */
function addressGuard(req, pinned) {
  const check = typeof req.checkIp === 'function' ? req.checkIp : null;
  const hasPin = Array.isArray(req.pin) && req.pin.length > 0;
  if (pinned.length === 0 && check === null) {
    return hasPin ? () => false : null;
  }
  return (ip) => {
    const packed = inetPton(String(ip).replace(/^\[|\]$/g, ''));
    if (packed === null) {
      return false;
    }
    if (pinned.length > 0 && !pinned.some((p) => p.length === packed.length && p.every((b, i) => b === packed[i]))) {
      return false;
    }
    try {
      return check === null || Boolean(check(/** @type {string} */ (inetNtop(packed))));
    } catch {
      return false;
    }
  };
}

/**
 * Lower-case names, trimmed values; repeats joined with ", " (X-Robots-Tag with "\n").
 * @param {string[]} raw rawHeaders: name, value, name, value…
 * @returns {Record<string, string>}
 */
function collectHeaders(raw) {
  /** @type {Record<string, string>} */
  const out = Object.create(null);
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i].trim().toLowerCase();
    const value = raw[i + 1].trim();
    if (name in out) {
      out[name] += (name === 'x-robots-tag' ? '\n' : ', ') + value;
    } else {
      out[name] = value;
    }
  }
  return out;
}

/**
 * The decoder for a Content-Encoding, null for identity, or 'bad' for one we don't decode.
 * @param {string|undefined} encoding
 * @param {Uint8Array} head the first bytes of the body (to tell zlib from raw deflate)
 * @returns {import('node:stream').Transform|null|'bad'}
 */
function decoderFor(encoding, head) {
  const e = (encoding ?? '').trim().toLowerCase();
  if (e === '' || e === 'identity') {
    return null;
  }
  if (e === 'gzip' || e === 'x-gzip') {
    return zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH });
  }
  if (e === 'deflate') {
    // "deflate" is meant to be zlib-wrapped; some servers send raw deflate (cURL accepts both)
    const zlibWrapped = head.length >= 2 && (head[0] & 0x0f) === 8 && ((head[0] << 8) | head[1]) % 31 === 0;
    return zlibWrapped
      ? zlib.createInflate({ finishFlush: zlib.constants.Z_SYNC_FLUSH })
      : zlib.createInflateRaw({ finishFlush: zlib.constants.Z_SYNC_FLUSH });
  }
  return 'bad';
}

/**
 * Maps a socket/TLS/HTTP error to the OutResponse error text.
 * @param {unknown} e
 * @param {'connect'|'tls'|'transfer'} phase
 * @returns {string}
 */
function errorText(e, phase) {
  const code = e !== null && typeof e === 'object' && 'code' in e ? String(/** @type {{ code: unknown }} */ (e).code) : '';
  if (phase === 'tls') {
    if (/CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS_CERT_ALTNAME|HOSTNAME|EXPIRED|SIGNATURE/i.test(code)) {
      return curlError(CURL.PEER_FAILED_VERIFICATION);
    }
    return curlError(CURL.SSL_CONNECT_ERROR);
  }
  if (phase === 'connect') {
    return curlError(CURL.COULDNT_CONNECT);
  }
  if (code === 'ECONNRESET' && phase === 'transfer') {
    return curlError(CURL.RECV_ERROR);
  }
  if (code === 'HPE_INVALID_CONSTANT' || code.startsWith('HPE_')) {
    return curlError(CURL.RECV_ERROR);
  }
  return curlError(CURL.RECV_ERROR);
}

/**
 * NodeTransport: the Node runtime's Transport (spec 5.2). Stateless; one connection per request.
 */
export class NodeTransport {
  /** @type {NodeTransportOptions} */
  #opts;

  /**
   * @param {NodeTransportOptions} [opts]
   */
  constructor(opts = {}) {
    this.#opts = { ...opts };
  }

  /**
   * @param {OutRequest} req
   * @returns {Promise<NodeOutResponse>}
   */
  async send(req) {
    const started = Date.now();
    const connectMs = req.connectTimeoutMs > 0 ? req.connectTimeoutMs : 1000; // cURL: max(1, s)
    const totalMs = req.timeoutMs > 0 ? req.timeoutMs : 1000;
    const isGet = req.method === 'GET';
    const cap = Math.max(0, Math.floor(req.maxBytes ?? (isGet ? DEFAULT_MAX_BYTES : POST_MAX_BYTES)));

    /** @type {URL} */
    let url;
    try {
      url = new URL(req.url);
    } catch {
      return noResponse(curlError(CURL.URL_MALFORMAT));
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return noResponse(curlError(CURL.UNSUPPORTED_PROTOCOL));
    }
    const secure = url.protocol === 'https:';
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const port = url.port !== '' ? Number(url.port) : secure ? 443 : 80;
    const pins = parsePins(Array.isArray(req.pin) ? req.pin : []);
    const guard = addressGuard(req, pins.all);
    if (Array.isArray(req.pin) && req.pin.length > 0 && pins.all.length === 0) {
      return noResponse(ADDRESS_NOT_ALLOWED); // a pin we can't read allows nothing (no DNS either)
    }

    /** @type {Set<import('node:net').Socket>} */
    const sockets = new Set();
    /** @type {import('node:http').ClientRequest|null} */
    let clientRequest = null;
    /** @type {NodeJS.Timeout|undefined} */
    let totalTimer;
    let closed = false;

    const result = new Promise((resolve) => {
      /** @type {(r: NodeOutResponse) => void} */
      const finish = (r) => {
        clearTimeout(totalTimer);
        resolve(r);
      };
      totalTimer = setTimeout(() => {
        finish(noResponse(curlError(CURL.OPERATION_TIMEDOUT), true));
        clientRequest?.destroy();
        for (const s of sockets) {
          s.destroy();
        }
      }, totalMs);

      this.#connect({ host, port, secure, pins, guard, connectMs, started, sockets })
        .then((socket) => {
          if (closed) {
            socket.destroy();
            return;
          }
          clientRequest = this.#exchange(req, url, host, port, secure, socket, cap, isGet, finish);
        })
        .catch((/** @type {unknown} */ e) => {
          if (e instanceof SendFailure) {
            finish(noResponse(e.error, e.timedOut));
          } else {
            finish(noResponse(curlError(CURL.COULDNT_CONNECT)));
          }
        });
    });
    try {
      return await result;
    } finally {
      closed = true;
      clearTimeout(totalTimer);
      for (const s of sockets) {
        if (!s.destroyed) {
          s.destroy();
        }
      }
    }
  }

  /**
   * Resolves (or takes the pinned addresses), connects, checks the connected address, then TLS.
   * @param {{ host: string, port: number, secure: boolean, pins: { map: Map<string, string[]> },
   *   guard: ((ip: string) => boolean)|null, connectMs: number, started: number,
   *   sockets: Set<import('node:net').Socket> }} c
   * @returns {Promise<import('node:net').Socket>}
   */
  async #connect(c) {
    const deadline = c.started + c.connectMs;
    /** @type {string[]} */
    let addresses;
    const literal = inetPton(c.host) !== null && net.isIP(c.host) !== 0;
    const pinned = c.pins.map.get(c.host.toLowerCase() + ':' + c.port);
    if (literal) {
      addresses = [c.host];
    } else if (pinned !== undefined) {
      addresses = pinned; // CURLOPT_RESOLVE: no DNS query
    } else {
      addresses = await withDeadline(this.#resolve(c.host), deadline).catch((/** @type {unknown} */ e) => {
        throw e instanceof SendFailure ? e : new SendFailure(curlError(CURL.COULDNT_RESOLVE_HOST));
      });
      if (addresses.length === 0) {
        throw new SendFailure(curlError(CURL.COULDNT_RESOLVE_HOST));
      }
    }
    // An address the guard refuses is never connected to
    const allowed = c.guard === null ? addresses : addresses.filter((a) => /** @type {(ip: string) => boolean} */ (c.guard)(a));
    if (allowed.length === 0) {
      throw new SendFailure(ADDRESS_NOT_ALLOWED);
    }

    /** @type {SendFailure} */
    let last = new SendFailure(curlError(CURL.COULDNT_CONNECT));
    for (const address of allowed) {
      if (Date.now() >= deadline) {
        throw new SendFailure(curlError(CURL.OPERATION_TIMEDOUT), true);
      }
      /** @type {import('node:net').Socket} */
      let socket;
      try {
        socket = await tcpConnect(address, c.port, deadline, c.sockets);
      } catch (e) {
        last = e instanceof SendFailure ? e : new SendFailure(curlError(CURL.COULDNT_CONNECT));
        if (last.timedOut) {
          throw last;
        }
        continue;
      }
      // Second guard: the address actually connected to, before anything is written
      if (c.guard !== null && !c.guard(String(socket.remoteAddress ?? ''))) {
        socket.destroy();
        throw new SendFailure(ADDRESS_NOT_ALLOWED);
      }
      if (!c.secure) {
        return socket;
      }
      return tlsConnect(socket, c.host, this.#opts.ca, deadline, c.sockets);
    }
    throw last;
  }

  /**
   * A host's addresses for an unpinned request (system resolver, as cURL).
   * @param {string} host
   * @returns {Promise<string[]>}
   */
  async #resolve(host) {
    if (this.#opts.lookup) {
      return this.#opts.lookup(host);
    }
    const list = await dnsLookup(host, { all: true, order: 'verbatim' });
    return list.map((a) => a.address);
  }

  /**
   * Sends the request over the connected socket and reads the response.
   * @param {OutRequest} req
   * @param {URL} url
   * @param {string} host
   * @param {number} port
   * @param {boolean} secure
   * @param {import('node:net').Socket} socket
   * @param {number} cap
   * @param {boolean} isGet
   * @param {(r: NodeOutResponse) => void} finish
   * @returns {import('node:http').ClientRequest}
   */
  #exchange(req, url, host, port, secure, socket, cap, isGet, finish) {
    /** @type {Record<string, string>} */
    const headers = {};
    let hasAccept = false;
    let hasEncoding = false;
    for (const [name, value] of Object.entries(req.headers ?? {})) {
      const lower = name.toLowerCase();
      if (lower === 'accept') {
        hasAccept = true;
      } else if (lower === 'accept-encoding') {
        hasEncoding = true;
      } else if (lower === 'content-length' || lower === 'transfer-encoding' || lower === 'connection') {
        continue; // set by node:http from the body
      }
      headers[name] = String(value);
    }
    if (!hasAccept) {
      headers.Accept = '*/*';
    }
    if (!hasEncoding) {
      headers['Accept-Encoding'] = 'gzip, deflate';
    }
    headers.Connection = 'close';

    const lib = secure ? https : http;
    /** @type {import('node:http').RequestOptions} */
    const options = {
      method: req.method,
      host,
      port,
      path: url.pathname + url.search,
      headers,
      setHost: true,
      createConnection: () => socket,
    };
    if (url.username !== '' || url.password !== '') {
      options.auth = decodeURIComponent(url.username) + ':' + decodeURIComponent(url.password);
    }
    const creq = lib.request(options);
    let settled = false;
    /** @param {NodeOutResponse} r */
    const done = (r) => {
      if (!settled) {
        settled = true;
        finish(r);
      }
    };

    creq.on('error', (e) => done(noResponse(errorText(e, 'transfer'))));
    creq.on('response', (res) => {
      const status = res.statusCode ?? 0;
      const resHeaders = collectHeaders(res.rawHeaders);
      /** @type {Uint8Array[]} */
      const chunks = [];
      let size = 0;
      let truncated = false;
      /** @type {import('node:stream').Transform|null} */
      let decoder = null;
      let decided = false;

      const complete = () => {
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const c of chunks) {
          bytes.set(c, offset);
          offset += c.length;
        }
        /** @type {NodeOutResponse} */
        const out = {
          status,
          headers: resHeaders,
          body: new TextDecoder('utf-8').decode(bytes),
          error: null,
          timedOut: false,
        };
        if (isGet) {
          out.bytes = bytes;
        }
        done(out);
      };

      /** @param {Uint8Array} chunk */
      const take = (chunk) => {
        if (truncated) {
          return;
        }
        const room = cap - size;
        if (room <= 0 || chunk.length >= room) {
          if (room > 0) {
            chunks.push(chunk.subarray(0, room));
            size += room;
          }
          truncated = true;
          complete(); // we stopped on purpose at maxBytes
          decoder?.destroy();
          res.destroy();
          creq.destroy();
          return;
        }
        chunks.push(chunk);
        size += chunk.length;
      };

      res.on('error', (e) => {
        if (!truncated) {
          done(noResponse(errorText(e, 'transfer')));
        }
      });
      res.on('close', () => {
        if (!truncated && !res.complete) {
          done(noResponse(curlError(CURL.RECV_ERROR)));
        }
      });

      /** @param {Buffer} first */
      const start = (first) => {
        decided = true;
        const d = decoderFor(res.headers['content-encoding'], first);
        if (d === 'bad') {
          done(noResponse(curlError(CURL.BAD_CONTENT_ENCODING)));
          res.destroy();
          creq.destroy();
          return false;
        }
        decoder = d;
        if (decoder !== null) {
          decoder.on('data', (/** @type {Buffer} */ c) => take(new Uint8Array(c.buffer, c.byteOffset, c.length)));
          decoder.on('error', () => {
            if (!truncated) {
              done(noResponse(curlError(CURL.BAD_CONTENT_ENCODING)));
              res.destroy();
              creq.destroy();
            }
          });
          decoder.on('end', () => {
            if (!truncated) {
              complete();
            }
          });
        }
        return true;
      };

      res.on('data', (/** @type {Buffer} */ chunk) => {
        if (truncated || settled) {
          return;
        }
        if (!decided && !start(chunk)) {
          return;
        }
        if (decoder !== null) {
          decoder.write(chunk);
        } else {
          take(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length));
        }
      });
      res.on('end', () => {
        if (truncated || settled) {
          return;
        }
        if (!decided) {
          if (!start(Buffer.alloc(0))) {
            return;
          }
        }
        if (decoder !== null) {
          decoder.end();
        } else {
          complete();
        }
      });
    });

    if (isGet) {
      creq.end();
    } else {
      creq.end(req.body ?? '');
    }
    return creq;
  }
}

/**
 * Rejects with a timeout SendFailure once the deadline passes.
 * @template T
 * @param {Promise<T>} p
 * @param {number} deadline epoch ms
 * @returns {Promise<T>}
 */
function withDeadline(p, deadline) {
  /** @type {NodeJS.Timeout|undefined} */
  let timer;
  const t = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new SendFailure(curlError(CURL.OPERATION_TIMEDOUT), true)), Math.max(0, deadline - Date.now()));
  });
  return /** @type {Promise<T>} */ (Promise.race([p, t])).finally(() => clearTimeout(timer));
}

/**
 * Opens a TCP connection to one address.
 * @param {string} address
 * @param {number} port
 * @param {number} deadline
 * @param {Set<import('node:net').Socket>} sockets
 * @returns {Promise<import('node:net').Socket>}
 */
function tcpConnect(address, port, deadline, sockets) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: address, port, noDelay: true });
    sockets.add(socket);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new SendFailure(curlError(CURL.OPERATION_TIMEDOUT), true));
    }, Math.max(0, deadline - Date.now()));
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.removeAllListeners('error');
      socket.on('error', () => {}); // node:http adds its own listener; nothing may go unhandled meanwhile
      resolve(socket);
    });
    socket.once('error', (e) => {
      clearTimeout(timer);
      socket.destroy();
      reject(new SendFailure(errorText(e, 'connect')));
    });
  });
}

/**
 * Starts TLS on a connected socket with SNI and certificate checks for `host`.
 * @param {import('node:net').Socket} socket
 * @param {string} host the URL's host name (an IP literal sends no SNI, as cURL)
 * @param {NodeTransportOptions['ca']} ca extra trusted roots
 * @param {number} deadline
 * @param {Set<import('node:net').Socket>} sockets
 * @returns {Promise<import('node:net').Socket>}
 */
function tlsConnect(socket, host, ca, deadline, sockets) {
  return new Promise((resolve, reject) => {
    /** @type {import('node:tls').ConnectionOptions} */
    const options = {
      socket,
      host,
      ALPNProtocols: ['http/1.1'],
      rejectUnauthorized: true,
    };
    if (net.isIP(host) === 0) {
      options.servername = host;
    }
    if (ca !== undefined) {
      options.ca = [...tls.rootCertificates, ...(Array.isArray(ca) ? ca : [ca]).map((c) => String(c))];
    }
    const secure = tls.connect(options);
    sockets.add(secure);
    const timer = setTimeout(() => {
      secure.destroy();
      reject(new SendFailure(curlError(CURL.OPERATION_TIMEDOUT), true));
    }, Math.max(0, deadline - Date.now()));
    secure.once('secureConnect', () => {
      clearTimeout(timer);
      secure.removeAllListeners('error');
      secure.on('error', () => {});
      resolve(secure);
    });
    secure.once('error', (e) => {
      clearTimeout(timer);
      secure.destroy();
      reject(new SendFailure(errorText(e, 'tls')));
    });
  });
}

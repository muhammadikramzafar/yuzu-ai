// @ts-check
/**
 * `@yuzu-ai/core/http`: the node:http adapter (spec/v0.3.md 14.2).
 *
 *   const listener = createRequestListener(yuzu, { trustProxy: false });
 *   http.createServer(listener).listen(8080);
 *
 *   const server = await serve(yuzu, { port: 8080, host: '0.0.0.0' });   // CLI and Docker
 *
 * - Client address: the socket's, unless you configure a proxy (see `TrustProxy` in common.js):
 *   `ipHeader` reads a header your proxy sets; `trustProxy` reads X-Forwarded-For from the right
 *   (never the left-most entry, which the client controls) and X-Forwarded-Proto.
 * - Body: at most 64 KiB is read; the rest is discarded as it arrives (6.1).
 * - Without `fallthrough`, every request goes to Yuzu (unknown paths answer its 404 JSON); with
 *   it, only paths under publicPath/adminPath do.
 * - `serve()` does not run the scheduler: the CLI runs its own 10-minute timer (N1).
 */

import http from 'node:http';
import {
  lingerIfUnread, callApp, clientInfo, isYuzuPath, loggerFor, readNodeBody, serverError, targetPath, webRequest, writeNodeResponse, yuzuPaths,
} from './common.js';

/** @typedef {import('./common.js').YuzuAppLike} YuzuAppLike */
/** @typedef {import('./common.js').TrustProxy} TrustProxy */

/**
 * @typedef {object} ListenerOptions
 * @property {TrustProxy} [trustProxy] default false: the socket address only
 * @property {string} [ipHeader] a client-address header your proxy sets, e.g. 'cf-connecting-ip'
 * @property {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void} [fallthrough]
 *   handles non-Yuzu paths; default: Yuzu answers them (404 JSON)
 * @property {string} [publicPath] default app.publicPath, else '/yuzu/'
 * @property {string} [adminPath] default app.adminPath, else '/yuzu-admin/'
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log]
 * @property {boolean} [install] run app.install() once before the first request (default true)
 */

/**
 * @param {YuzuAppLike} app
 * @param {ListenerOptions} [opts]
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void}
 */
export function createRequestListener(app, opts = {}) {
  if (app === null || typeof app !== 'object' || typeof app.handle !== 'function') {
    throw new TypeError('Yuzu: createRequestListener() needs the app createYuzu() returns');
  }
  const paths = yuzuPaths(app, opts);
  const log = loggerFor(app, opts.log);
  // Validate the proxy list up front (a typo must not silently trust nobody, or everybody)
  clientInfo({ socketIp: '127.0.0.1', encrypted: false, headers: {} }, opts);

  return function yuzuListener(req, res) {
    const target = req.url ?? '/';
    if (opts.fallthrough && !isYuzuPath(targetPath(target), paths)) {
      opts.fallthrough(req, res);
      return;
    }
    handleNode(app, req, res, opts, paths, log).catch(() => {
      if (!res.headersSent) {
        writeNodeResponse(res, serverError(false), 'GET').catch(() => res.destroy());
      } else {
        res.destroy();
      }
    });
  };
}

/**
 * @param {YuzuAppLike} app
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {ListenerOptions} opts
 * @param {import('./common.js').YuzuPaths} paths
 * @param {(level: 'error'|'warn'|'info', message: string) => void} log
 */
async function handleNode(app, req, res, opts, paths, log) {
  const socket = /** @type {import('node:net').Socket & { encrypted?: boolean }} */ (req.socket);
  const info = clientInfo({ socketIp: socket.remoteAddress ?? '', encrypted: socket.encrypted === true, headers: req.headers }, opts);
  const method = (req.method ?? 'GET').toUpperCase();
  const body = method === 'GET' || method === 'HEAD' ? null : await readNodeBody(req);
  if (body === null) {
    req.resume();
  }
  /** @type {Request} */
  let request;
  try {
    request = webRequest({ method, target: req.url ?? '/', rawHeaders: req.rawHeaders, https: info.https, body });
  } catch {
    await writeNodeResponse(res, new Response(JSON.stringify({ ok: false, error: 'invalid', message: 'Bad request.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    }), method);
    return;
  }
  const response = await callApp(app, request, { ip: info.ip, https: info.https }, paths, log, { install: opts.install });
  lingerIfUnread(req, res);
  await writeNodeResponse(res, response, method);
}

/**
 * @typedef {ListenerOptions & { port?: number, host?: string, server?: import('node:http').ServerOptions }} ServeOptions
 */

/**
 * @typedef {object} YuzuServer
 * @property {import('node:http').Server} server
 * @property {number} port the bound port (useful with port 0)
 * @property {string} host
 * @property {string} url e.g. http://127.0.0.1:8080/
 * @property {() => Promise<void>} close stops accepting, ends idle connections, waits for the rest
 */

/**
 * Starts a node:http server for the app (the CLI's `yuzu serve` and the Docker image).
 * Resolves once it listens.
 * @param {YuzuAppLike} app
 * @param {ServeOptions} [opts]
 * @returns {Promise<YuzuServer>}
 */
export function serve(app, opts = {}) {
  const { port = 8080, host = '0.0.0.0', server: serverOptions = {}, ...listenerOptions } = opts;
  const listener = createRequestListener(app, listenerOptions);
  const server = http.createServer({ requestTimeout: 30_000, headersTimeout: 20_000, ...serverOptions }, listener);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const address = server.address();
      const bound = address !== null && typeof address === 'object' ? address.port : port;
      const shown = host.includes(':') ? `[${host}]` : host;
      resolve({
        server,
        port: bound,
        host,
        url: `http://${shown}:${bound}/`,
        close: () => new Promise((done) => {
          server.close(() => done(undefined));
          server.closeIdleConnections();
        }),
      });
    });
  });
}

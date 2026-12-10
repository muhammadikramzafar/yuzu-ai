// @ts-check
/**
 * `@yuzu-ai/core/express`: Express middleware (spec/v0.3.md 14.3). Works with Express 4 and 5;
 * nothing is imported from `express`.
 *
 *   app.set('trust proxy', 'loopback');   // Express decides req.ip: trust only your real proxies
 *   app.use(yuzuExpress(yuzu));           // before express.json(): Yuzu reads the raw body
 *   app.use(express.json());
 *
 * - Requests under publicPath/adminPath (and the bare admin path) go to Yuzu; others to next().
 * - Client address: `req.ip`, so Express's `trust proxy` setting decides. Leave it off unless a
 *   proxy is in front, and then name it ('loopback', a CIDR list or a hop count); `true` trusts
 *   any X-Forwarded-For a visitor sends.
 * - `https`: `req.secure`.
 * - Body: at most 64 KiB. If a body parser already read the stream, `req.body` is re-serialised
 *   (JSON for objects) and a warning is logged once: mount Yuzu first.
 */

import { Buffer } from 'node:buffer';
import { lingerIfUnread, callApp, isYuzuPath, loggerFor, readNodeBody, targetPath, webRequest, writeNodeResponse, yuzuPaths } from './common.js';
import { MAX_BODY_BYTES } from '../http/request.js';

/** @typedef {import('./common.js').YuzuAppLike} YuzuAppLike */

/**
 * The fields of an Express request the middleware reads (structural; Express 4 and 5).
 * @typedef {import('node:http').IncomingMessage & { ip?: string, secure?: boolean, originalUrl?: string, body?: unknown, _body?: boolean }} ExpressRequest
 */

/**
 * @typedef {object} ExpressOptions
 * @property {string} [publicPath] default app.publicPath, else '/yuzu/'
 * @property {string} [adminPath] default app.adminPath, else '/yuzu-admin/'
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log]
 * @property {boolean} [install] run app.install() once before the first request (default true)
 */

/**
 * @param {YuzuAppLike} app
 * @param {ExpressOptions} [opts]
 * @returns {(req: ExpressRequest, res: import('node:http').ServerResponse, next: (err?: unknown) => void) => void}
 */
export function yuzuExpress(app, opts = {}) {
  if (app === null || typeof app !== 'object' || typeof app.handle !== 'function') {
    throw new TypeError('Yuzu: yuzuExpress() needs the app createYuzu() returns');
  }
  const paths = yuzuPaths(app, opts);
  const log = loggerFor(app, opts.log);
  let parserWarned = false;

  return function yuzuMiddleware(req, res, next) {
    const target = req.originalUrl ?? req.url ?? '/';
    if (!isYuzuPath(targetPath(target), paths)) {
      next();
      return;
    }
    (async () => {
      const method = (req.method ?? 'GET').toUpperCase();
      const https = req.secure === true;
      /** @type {Uint8Array|null} */
      let body = null;
      if (method !== 'GET' && method !== 'HEAD') {
        if (req.readableEnded || req._body === true) {
          if (!parserWarned) {
            parserWarned = true;
            log('warn', 'a body parser ran before yuzuExpress(): mount yuzuExpress() before express.json()');
          }
          body = reserialise(req.body);
        } else {
          body = await readNodeBody(req);
        }
      } else {
        req.resume();
      }
      const request = webRequest({ method, target, rawHeaders: req.rawHeaders, https, body });
      const ip = typeof req.ip === 'string' && req.ip !== '' ? req.ip : (req.socket.remoteAddress ?? '0.0.0.0');
      const response = await callApp(app, request, { ip, https }, paths, log, { install: opts.install });
      lingerIfUnread(req, res);
      await writeNodeResponse(res, response, method);
    })().catch(next);
  };
}

/**
 * The body a parser left in req.body, as bytes (at most 64 KiB).
 * @param {unknown} parsed
 * @returns {Uint8Array}
 */
function reserialise(parsed) {
  /** @type {Uint8Array} */
  let bytes;
  if (parsed === undefined || parsed === null) {
    bytes = new Uint8Array(0);
  } else if (parsed instanceof Uint8Array) {
    bytes = parsed;
  } else if (typeof parsed === 'string') {
    bytes = Buffer.from(parsed, 'utf8');
  } else {
    bytes = Buffer.from(JSON.stringify(parsed) ?? '', 'utf8');
  }
  return bytes.length > MAX_BODY_BYTES ? bytes.subarray(0, MAX_BODY_BYTES) : bytes;
}

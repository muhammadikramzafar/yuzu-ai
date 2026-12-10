// @ts-check
/**
 * `@yuzu-ai/core/fastify`: a Fastify plugin (spec/v0.3.md 14.4). Works with Fastify 4 and 5; a
 * plain async plugin function with nothing imported from `fastify`.
 *
 *   const app = Fastify({ trustProxy: false });        // or your proxies' addresses, never true blindly
 *   await app.register(yuzuFastify, { yuzu });
 *
 * - Registers every method for `${publicPath}*`, `${adminPath}*` and the bare admin path, inside
 *   the plugin's own encapsulated context (`Symbol.for('skip-override')` is not set), so its
 *   content-type parser doesn't change the host's other routes.
 * - The parser takes any content type and reads at most 64 KiB; a larger body is cut, not refused
 *   with 413 (6.1). The rest is discarded as it arrives.
 * - Client address: `request.ip` (Fastify's `trustProxy` decides); `https`: `request.protocol`.
 * - The response's headers are set as Yuzu gives them; each Set-Cookie stays a separate header.
 */

import { lingerIfUnread, callApp, loggerFor, readNodeBody, webRequest, yuzuPaths } from './common.js';

/** @typedef {import('./common.js').YuzuAppLike} YuzuAppLike */

/**
 * @typedef {object} FastifyPluginOptions
 * @property {YuzuAppLike} yuzu the app createYuzu() returns
 * @property {string} [publicPath] default yuzu.publicPath, else '/yuzu/'
 * @property {string} [adminPath] default yuzu.adminPath, else '/yuzu-admin/'
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log]
 * @property {boolean} [install] run yuzu.install() once before the first request (default true)
 */

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'];

/**
 * The plugin. `fastify` and the request/reply objects are read structurally.
 * @param {any} fastify
 * @param {FastifyPluginOptions} opts
 * @returns {Promise<void>}
 */
export async function yuzuFastify(fastify, opts) {
  const app = opts?.yuzu;
  if (app === null || typeof app !== 'object' || typeof app.handle !== 'function') {
    throw new TypeError('Yuzu: register yuzuFastify with { yuzu }, the app createYuzu() returns');
  }
  const paths = yuzuPaths(app, opts);
  const log = loggerFor(app, opts.log);

  fastify.removeAllContentTypeParsers();
  fastify.addContentTypeParser('*', (/** @type {any} */ request, /** @type {import('node:http').IncomingMessage} */ payload, /** @type {(err: Error|null, body?: unknown) => void} */ done) => {
    readNodeBody(payload).then((bytes) => done(null, bytes), (e) => done(e));
  });

  /**
   * @param {any} request
   * @param {any} reply
   */
  const handler = async (request, reply) => {
    const raw = /** @type {import('node:http').IncomingMessage} */ (request.raw);
    const method = String(request.method ?? raw.method ?? 'GET').toUpperCase();
    const https = request.protocol === 'https';
    const body = request.body instanceof Uint8Array ? request.body : null;
    const web = webRequest({ method, target: raw.url ?? '/', rawHeaders: raw.rawHeaders, https, body });
    const ip = typeof request.ip === 'string' && request.ip !== '' ? request.ip : (raw.socket?.remoteAddress ?? '0.0.0.0');
    const response = await callApp(app, web, { ip, https }, paths, log, { install: opts.install });

    reply.code(response.status);
    for (const [name, value] of response.headers) {
      if (name !== 'set-cookie') {
        reply.header(name, value);
      }
    }
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) {
      reply.header('set-cookie', cookies);
    }
    lingerIfUnread(raw, reply.raw);
    if (method === 'HEAD' || response.body === null) {
      return reply.send();
    }
    return reply.send(Buffer.from(await response.arrayBuffer()));
  };

  const routes = [paths.publicPath + '*', paths.adminPath + '*'];
  if (paths.adminBare !== '' && paths.adminBare !== paths.adminPath) {
    routes.push(paths.adminBare);
  }
  for (const url of routes) {
    fastify.route({ method: METHODS, url, handler, exposeHeadRoute: false, bodyLimit: 65536 });
  }
}

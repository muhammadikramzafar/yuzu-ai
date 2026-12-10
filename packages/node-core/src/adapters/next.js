// @ts-check
/**
 * `@yuzu-ai/core/next`: Next.js App Router route handlers (spec/v0.3.md 14.5). Nothing is
 * imported from `next`: a route handler is `(request: Request, context) => Response`, and
 * Next's `NextRequest` is a `Request`.
 *
 *   // app/yuzu/[...path]/route.js
 *   export const runtime = 'nodejs';
 *   export const dynamic = 'force-dynamic';
 *   export const { GET, HEAD, POST, OPTIONS } = yuzuRoute(yuzu, { ip: (req) => req.headers.get('x-real-ip') });
 *
 *   // app/api/yuzu-cron/route.js
 *   export const { GET } = yuzuCron(yuzu, { secret: process.env.CRON_SECRET, budgetSeconds: 50 });
 *
 * - The route's URL path must equal publicPath/adminPath: Yuzu routes on the full path.
 * - Client address: route handlers see no socket, so `ip` (a function of the request) is required,
 *   except on Vercel (`VERCEL=1`), where the default reads `x-real-ip`, which Vercel's edge sets.
 *   Only read a header your platform sets and overwrites. Without either, every visitor shares
 *   0.0.0.0 (stricter limits) and a warning is logged once.
 * - `https`: the request URL's scheme, unless the `https` option says otherwise.
 * - `install()` runs on the first request of each server instance; `next build` never touches the
 *   database.
 * - Node.js runtime only: on the Edge runtime the handlers throw.
 */

import { callApp, loggerFor, yuzuPaths } from './common.js';
import { phpValidateIp } from '../support/inet.js';
import { timingSafeEqual } from '../support/bytes.js';

/** @typedef {import('./common.js').YuzuAppLike} YuzuAppLike */
/** @typedef {(request: Request, context?: unknown) => Promise<Response>} RouteHandler */

/**
 * @typedef {object} NextRouteOptions
 * @property {(request: Request) => string|null|undefined} [ip] the client address (required off Vercel)
 * @property {boolean | ((request: Request) => boolean)} [https] default: the URL's scheme
 * @property {(request: Request) => string|null|undefined} [country] a country your platform sets (ISO alpha-2)
 * @property {string} [publicPath]
 * @property {string} [adminPath]
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log]
 */

const EDGE_MESSAGE = 'Yuzu: the Next.js handlers need the Node.js runtime. Add `export const runtime = \'nodejs\'` to the route file.';

function assertNode() {
  if (typeof process === 'undefined' || !process.versions || typeof process.versions.node !== 'string') {
    throw new Error(EDGE_MESSAGE);
  }
}

/**
 * @param {YuzuAppLike} app
 * @param {NextRouteOptions} [opts]
 * @returns {{ GET: RouteHandler, HEAD: RouteHandler, POST: RouteHandler, PUT: RouteHandler, DELETE: RouteHandler, OPTIONS: RouteHandler, PATCH: RouteHandler }}
 */
export function yuzuRoute(app, opts = {}) {
  if (app === null || typeof app !== 'object' || typeof app.handle !== 'function') {
    throw new TypeError('Yuzu: yuzuRoute() needs the app createYuzu() returns');
  }
  const paths = yuzuPaths(app, opts);
  const log = loggerFor(app, opts.log);
  let warned = false;

  /**
   * @param {Request} request
   * @returns {string}
   */
  const clientIp = (request) => {
    /** @type {string|null|undefined} */
    let value;
    if (typeof opts.ip === 'function') {
      value = opts.ip(request);
    } else if (process.env.VERCEL === '1') {
      value = request.headers.get('x-real-ip');
    } else {
      if (!warned) {
        warned = true;
        log('warn', 'yuzuRoute() has no `ip` option: every visitor shares one address (0.0.0.0) for rate limits');
      }
      return '0.0.0.0';
    }
    const ip = typeof value === 'string' ? value.trim() : '';
    return ip !== '' && phpValidateIp(ip) !== null ? ip : '0.0.0.0';
  };

  /** @type {RouteHandler} */
  const handler = async (request) => {
    assertNode();
    let https;
    if (typeof opts.https === 'function') {
      https = Boolean(opts.https(request));
    } else if (typeof opts.https === 'boolean') {
      https = opts.https;
    } else {
      https = new URL(request.url).protocol === 'https:';
    }
    /** @type {{ ip: string, https: boolean, country?: string|null }} */
    const info = { ip: clientIp(request), https };
    if (typeof opts.country === 'function') {
      const c = opts.country(request);
      info.country = typeof c === 'string' && /^[A-Za-z]{2}$/.test(c.trim()) ? c.trim().toUpperCase() : null;
    }
    return callApp(app, request, info, paths, log);
  };
  return { GET: handler, HEAD: handler, POST: handler, PUT: handler, DELETE: handler, OPTIONS: handler, PATCH: handler };
}

/**
 * @typedef {object} NextCronOptions
 * @property {string|undefined} secret CRON_SECRET (Vercel Cron sends `Authorization: Bearer <secret>`)
 * @property {number} [budgetSeconds] default 50
 * @property {boolean} [crawl] default true
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log]
 */

/**
 * A GET handler that runs one scheduled() pass (spec 15) when the bearer token matches.
 * @param {YuzuAppLike} app
 * @param {NextCronOptions} opts
 * @returns {{ GET: RouteHandler }}
 */
export function yuzuCron(app, opts) {
  if (app === null || typeof app !== 'object' || typeof app.scheduled !== 'function') {
    throw new TypeError('Yuzu: yuzuCron() needs the app createYuzu() returns');
  }
  const log = loggerFor(app, opts?.log);
  const secret = typeof opts?.secret === 'string' ? opts.secret : '';
  /**
   * @param {number} status
   * @param {unknown} data
   */
  const json = (status, data) => new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  });

  /** @type {RouteHandler} */
  const GET = async (request) => {
    assertNode();
    const auth = request.headers.get('authorization') ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    // An unset or short secret never matches (a missing CRON_SECRET must not open the route)
    const ok = secret.length >= 16 && timingSafeEqual(secret, token);
    if (!ok) {
      if (secret.length < 16) {
        log('warn', 'yuzuCron(): set CRON_SECRET (16 characters or more) to run scheduled jobs');
      }
      return json(401, { ok: false, error: 'unauthorized' });
    }
    try {
      const report = await /** @type {NonNullable<YuzuAppLike['scheduled']>} */ (app.scheduled).call(app, {
        budgetSeconds: opts.budgetSeconds ?? 50,
        crawl: opts.crawl ?? true,
      });
      return json(200, report);
    } catch (e) {
      log('error', 'scheduled run failed (' + (e instanceof Error ? e.name : typeof e) + ')');
      return json(500, { ok: false, error: 'server_error' });
    }
  };
  return { GET };
}

// @ts-check
/**
 * `@yuzu-ai/core/worker`: the Cloudflare Worker entry (spec/v0.3.md 14.6, 16) and the Worker
 * runtime (5.1). Shared core: no Node API.
 *
 *   // templates/cloudflare/src/worker.js
 *   import { createWorker } from '@yuzu-ai/core/worker';
 *   export default createWorker({ config: (env) => ({ site: { name: env.YUZU_SITE_NAME, url: env.YUZU_SITE_URL } }) });
 *
 * Everything else comes from `env` (16.4): YUZU_SECRET, DB (D1), YUZU_TABLE_PREFIX, YUZU_SITE_NAME,
 * YUZU_SITE_URL, YUZU_CONFIG (JSON), YUZU_PUBLIC_PATH, YUZU_ADMIN_PATH, MAIL + YUZU_MAIL_FROM,
 * YUZU_<PROVIDER>_<FIELD> keys. YUZU_DEV is ignored: dev mode can't be on in a deployed Worker.
 */

import { webRandomBytes } from '../runtime.js';
import { d1 } from '../../store/drivers/d1.js';
import { FetchTransport } from './transport.js';
import { dohResolver } from './doh.js';
import { assetsResources } from './resources.js';
import { cloudflareMailer } from './mail.js';

export { FetchTransport, PINNING_NOT_SUPPORTED, readBodyCapped } from './transport.js';
export { dohResolver, DOH_ENDPOINT } from './doh.js';
export { assetsResources } from './resources.js';
export { cloudflareMailer, buildRawEmail, encodeHeaderValue } from './mail.js';
export { d1 } from '../../store/drivers/d1.js';

/** @typedef {import('../runtime.js').Runtime} Runtime */
/** @typedef {import('../runtime.js').Resources} Resources */
/** @typedef {import('./resources.js').AssetsBinding} AssetsBinding */

/**
 * The Worker `env`: bindings and string vars/secrets.
 * @typedef {Record<string, unknown>} WorkerEnv
 */

/**
 * The part of YuzuApp (spec 14.1) the Worker uses.
 * @typedef {object} WorkerApp
 * @property {(request: Request, info: { ip: string, https: boolean, country?: string|null }) => Promise<Response>} handle
 * @property {() => Promise<number>} install
 * @property {(opts?: Record<string, unknown>) => Promise<object>} scheduled
 */

/**
 * @typedef {object} WorkerOptions
 * @property {Record<string, unknown> | ((env: WorkerEnv) => Record<string, unknown>)} [config] host config,
 *   merged over the env-derived config (objects key by key)
 * @property {Record<string, Record<string, string>> | ((env: WorkerEnv) => Record<string, Record<string, string>>)} [keys]
 * @property {string} [publicPath] default env.YUZU_PUBLIC_PATH, else '/yuzu/'
 * @property {string} [adminPath] default env.YUZU_ADMIN_PATH, else '/yuzu-admin/'
 * @property {(env: WorkerEnv) => Record<string, unknown>} [options] any other createYuzu() options (sources, onLead…)
 * @property {(options: Record<string, unknown>) => WorkerApp} [createYuzu] default: the core's createYuzu (tests may pass a fake)
 * @property {typeof fetch} [fetch] outgoing fetch (default globalThis.fetch)
 */

/**
 * @typedef {object} WorkerRuntimeOptions
 * @property {WorkerEnv} env
 * @property {typeof fetch} [fetch]
 * @property {Resources} [resources] default assetsResources(env.ASSETS)
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log]
 */

/**
 * The string vars and secrets of env, without YUZU_DEV (dev mode is impossible on a Worker).
 * @param {WorkerEnv} env
 * @returns {Readonly<Record<string, string|undefined>>}
 */
export function workerEnvStrings(env) {
  /** @type {Record<string, string>} */
  const out = Object.create(null);
  for (const [k, v] of Object.entries(env ?? {})) {
    if (typeof v === 'string' && k !== 'YUZU_DEV') {
      out[k] = v;
    }
  }
  return Object.freeze(out);
}

/**
 * The Worker runtime (5.1): FetchTransport, DoH resolver, assets resources, env strings,
 * console logging. Capabilities: no pinning, no private egress.
 * @param {WorkerRuntimeOptions} opts
 * @returns {Runtime}
 */
export function workerRuntime(opts) {
  const doFetch = opts.fetch;
  const log = opts.log ?? ((level, message) => {
    const line = String(message).startsWith('Yuzu') ? String(message) : 'Yuzu: ' + message;
    if (level === 'error') {
      console.error(line);
    } else if (level === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
  });
  return {
    name: 'worker',
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
    randomBytes: webRandomBytes,
    transport: new FetchTransport({ fetch: doFetch }),
    resolve: dohResolver({ fetch: doFetch }),
    resources: opts.resources ?? assetsResources(/** @type {AssetsBinding|undefined} */ (opts.env?.ASSETS)),
    env: workerEnvStrings(opts.env),
    log,
    capabilities: { pinning: false, privateEgress: false },
  };
}

/**
 * Objects merged key by key; lists and scalars replace (host config layering).
 * @param {unknown} base
 * @param {unknown} over
 * @returns {unknown}
 */
function merge(base, over) {
  if (!isObject(base) || !isObject(over)) {
    return over === undefined ? base : over;
  }
  /** @type {Record<string, unknown>} */
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
      continue;
    }
    out[k] = merge(out[k], v);
  }
  return out;
}

/**
 * @param {unknown} x
 * @returns {x is Record<string, unknown>}
 */
function isObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}

/**
 * @param {WorkerEnv} env
 * @param {string} name
 * @returns {string}
 */
function envString(env, name) {
  const v = env[name];
  return typeof v === 'string' ? v.trim() : '';
}

class SetupError extends Error {
  /** @param {string} hint */
  constructor(hint) {
    super(hint);
    this.name = 'SetupError';
  }
}

/**
 * A plain-text setup hint (spec 14.6): nothing else about the install is revealed.
 * @param {string} hint
 * @returns {Response}
 */
function setupResponse(hint) {
  return new Response(hint + '\n', {
    status: 500,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  });
}

/** @param {boolean} admin */
function serverError(admin) {
  const message = admin ? 'Something went wrong on the server. Try again.' : 'Something went wrong. Please try again.';
  return new Response(JSON.stringify({ ok: false, error: 'server_error', message }), {
    status: 500,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    },
  });
}

/**
 * The createYuzu() options for an env (16.4).
 * @param {WorkerEnv} env
 * @param {WorkerOptions} options
 * @param {Runtime} runtime
 * @returns {Record<string, unknown>}
 */
export function workerAppOptions(env, options, runtime) {
  const secret = envString(env, 'YUZU_SECRET');
  if (new TextEncoder().encode(secret).length < 32) {
    throw new SetupError('Yuzu: set the YUZU_SECRET secret (64 hex characters): npx wrangler secret put YUZU_SECRET');
  }
  const db = env.DB;
  if (db === null || typeof db !== 'object') {
    throw new SetupError('Yuzu: bind a D1 database as DB in wrangler.toml');
  }
  /** @type {unknown} */
  let config = {};
  const json = envString(env, 'YUZU_CONFIG');
  if (json !== '') {
    try {
      config = JSON.parse(json);
    } catch {
      throw new SetupError('Yuzu: YUZU_CONFIG is not valid JSON');
    }
    if (!isObject(config)) {
      throw new SetupError('Yuzu: YUZU_CONFIG must be a JSON object');
    }
  }
  /** @type {Record<string, string>} */
  const site = {};
  if (envString(env, 'YUZU_SITE_NAME') !== '') {
    site.name = envString(env, 'YUZU_SITE_NAME');
  }
  if (envString(env, 'YUZU_SITE_URL') !== '') {
    site.url = envString(env, 'YUZU_SITE_URL');
  }
  if (Object.keys(site).length > 0) {
    config = merge(config, { site });
  }
  const hostConfig = typeof options.config === 'function' ? options.config(env) : options.config;
  if (hostConfig !== undefined) {
    config = merge(config, dropEmpty(hostConfig));
  }

  const prefix = envString(env, 'YUZU_TABLE_PREFIX') || 'yuzu_';
  /** @type {Record<string, unknown>} */
  const out = {
    ...(options.options ? options.options(env) : {}),
    secret,
    database: d1(/** @type {import('../../store/drivers/d1.js').D1Binding} */ (db), { prefix }),
    runtime,
    config,
    dev: false,
    publicPath: envString(env, 'YUZU_PUBLIC_PATH') || options.publicPath || '/yuzu/',
    adminPath: envString(env, 'YUZU_ADMIN_PATH') || options.adminPath || '/yuzu-admin/',
    // Cloudflare's own country for the request (request.cf.country) is authoritative here
    country: (/** @type {{ country?: string|null }} */ req) => req?.country ?? null,
  };
  const keys = typeof options.keys === 'function' ? options.keys(env) : options.keys;
  if (keys !== undefined) {
    out.keys = keys;
  }
  const from = envString(env, 'YUZU_MAIL_FROM');
  const mail = env.MAIL;
  if (mail !== null && typeof mail === 'object' && from !== '') {
    out.mailer = cloudflareMailer(/** @type {import('./mail.js').SendEmailBinding} */ (mail), { from, log: runtime.log });
    out.mailFrom = from;
  }
  return out;
}

/**
 * Drops empty-string leaves from a host config made from env vars (an unset `[vars]` entry is "",
 * which must not lock a panel setting to an empty value).
 * @param {unknown} x
 * @returns {unknown}
 */
function dropEmpty(x) {
  if (!isObject(x)) {
    return x;
  }
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(x)) {
    if (v === '' || v === undefined) {
      continue;
    }
    const d = dropEmpty(v);
    if (isObject(d) && Object.keys(d).length === 0 && isObject(v) && Object.keys(v).length > 0) {
      continue;
    }
    out[k] = d;
  }
  return out;
}

/**
 * The client address Cloudflare sets for a Worker request (a client can't forge it).
 * @param {Request} request
 * @returns {string}
 */
function connectingIp(request) {
  const v = (request.headers.get('cf-connecting-ip') ?? '').trim();
  return v !== '' && /^[0-9a-fA-F:.]+$/.test(v) ? v : '0.0.0.0';
}

/**
 * request.cf.country when it is a real ISO code ("XX" unknown and "T1" Tor are not).
 * @param {Request} request
 * @returns {string|null}
 */
function cfCountry(request) {
  const cf = /** @type {{ cf?: { country?: unknown } }} */ (/** @type {unknown} */ (request)).cf;
  const c = typeof cf?.country === 'string' ? cf.country.toUpperCase() : '';
  return /^[A-Z]{2}$/.test(c) && c !== 'XX' ? c : null;
}

/**
 * @typedef {{ waitUntil(p: Promise<unknown>): void }} ExecutionContext
 * @typedef {{ cron?: string, scheduledTime?: number }} ScheduledController
 */

/**
 * The Worker: `{ fetch, scheduled }` (spec 14.6).
 * @param {WorkerOptions} [options]
 * @returns {{ fetch(request: Request, env: WorkerEnv, ctx?: ExecutionContext): Promise<Response>,
 *   scheduled(controller: ScheduledController, env: WorkerEnv, ctx?: ExecutionContext): Promise<void> }}
 */
export function createWorker(options = {}) {
  /** @type {WeakMap<object, { app: WorkerApp, admin: string, installed: Promise<void>|null, log: Runtime['log'] }>} */
  const states = new WeakMap();

  /**
   * The app for an env, built once per isolate and env object.
   * @param {WorkerEnv} env
   */
  async function state(env) {
    let s = states.get(env);
    if (s === undefined) {
      const runtime = workerRuntime({ env, fetch: options.fetch });
      const appOptions = workerAppOptions(env, options, runtime);
      const create = options.createYuzu ?? (await loadCreateYuzu());
      s = { app: create(appOptions), admin: String(appOptions.adminPath), installed: null, log: runtime.log };
      states.set(env, s);
    }
    return s;
  }

  /**
   * install() once per isolate (a schema version check after the first time); retried after a failure.
   * @param {{ app: WorkerApp, installed: Promise<void>|null }} s
   */
  function installed(s) {
    if (s.installed === null) {
      s.installed = s.app.install().then(() => undefined);
      s.installed.catch(() => {
        s.installed = null;
      });
    }
    return s.installed;
  }

  return {
    async fetch(request, env) {
      /** @type {Awaited<ReturnType<typeof state>>} */
      let s;
      try {
        s = await state(env);
      } catch (e) {
        if (e instanceof SetupError) {
          return setupResponse(e.message);
        }
        console.error('Yuzu: the Worker could not start (' + (e instanceof Error ? e.name : typeof e) + ')');
        return serverError(false);
      }
      try {
        await installed(s);
        return await s.app.handle(request, { ip: connectingIp(request), https: true, country: cfCountry(request) });
      } catch (e) {
        s.log('error', 'request failed (' + (e instanceof Error ? e.name : typeof e) + ')');
        const path = new URL(request.url).pathname;
        return serverError(path.startsWith(s.admin) || path === s.admin.replace(/\/$/, ''));
      }
    },

    async scheduled(controller, env, ctx) {
      const run = (async () => {
        /** @type {Awaited<ReturnType<typeof state>>} */
        let s;
        try {
          s = await state(env);
        } catch (e) {
          console.error(e instanceof SetupError ? e.message : 'Yuzu: the Worker could not start');
          return;
        }
        try {
          // */5: crawl steps only (no clean-up); the daily trigger and any other: clean-up, then crawl (16.5)
          const opts = controller?.cron === '*/5 * * * *'
            ? { budgetSeconds: 25, crawl: true, cleanup: false }
            : { budgetSeconds: 25 };
          await s.app.scheduled(opts);
        } catch (e) {
          s.log('error', 'scheduled run failed (' + (e instanceof Error ? e.name : typeof e) + ')');
        }
      })();
      if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(run);
      }
      await run;
    },
  };
}

/**
 * The core's createYuzu (package N5), loaded on first use.
 * @returns {Promise<(options: Record<string, unknown>) => WorkerApp>}
 */
async function loadCreateYuzu() {
  const mod = await import('../../app.js');
  return /** @type {(options: Record<string, unknown>) => WorkerApp} */ (/** @type {unknown} */ (mod.createYuzu));
}

// @ts-check
/**
 * createYuzu() (spec 14.1): the composition root. The returned YuzuApp holds what never changes
 * between requests (database, runtime, parsed catalog, packs, prompt template, time zones,
 * Crypto) and builds a fresh Yuzu scope for every request, as PHP builds one Yuzu per request.
 *
 * No per-request data lives in module scope (spec 19 item 40): one app per isolate or process
 * serves every request.
 */

import { Yuzu, VERSION } from './yuzu.js';
import { scheduled } from './scheduler.js';
import { Store } from './store/store.js';
import { Schema } from './store/schema.js';
import { Crypto } from './support/crypto.js';
import { Catalog } from './providers/catalog.js';
import { Packs } from './packs/packs.js';
import { Phone } from './leads/phone.js';
import { loadZones } from './support/hours.js';
import { Messages } from './support/messages.js';
import { MISSING_TEMPLATE } from './chat/prompt-builder.js';
import { InvalidArgumentError, errorClass } from './support/errors.js';
import { YuzuResponse, toWebResponse } from './http/response.js';
import { fromWebRequest } from './http/request.js';
import { byteLength, isPlainObject, phpTrim } from './support/php.js';

/** @typedef {import('./runtime/runtime.js').Runtime} Runtime */
/** @typedef {import('./store/database.js').Database} Database */
/** @typedef {import('./http/request.js').YuzuRequest} YuzuRequest */
/** @typedef {import('./yuzu.js').Shared} Shared */
/** @typedef {import('./yuzu.js').Mailer} Mailer */
/** @typedef {import('./knowledge/source.js').Source} Source */
/** @typedef {import('./providers/provider.js').Provider} Provider */
/** @typedef {import('./ai/chain-entry.js').ChainEntry} ChainEntry */
/** @typedef {import('./admin/auth.js').Auth} Auth */
/** @typedef {import('./scheduler.js').ScheduledOptions} ScheduledOptions */

/**
 * @typedef {object} YuzuOptions
 * @property {string} secret                       required, at least 32 bytes (64 hex recommended)
 * @property {Database|Promise<Database>} database  sqlite()/mysql()/postgres()/d1()
 * @property {Runtime} runtime                      nodeRuntime(), the Worker's, or testRuntime()
 * @property {Record<string, unknown>} [config]     host config (settings tree); wins over the panel
 * @property {Record<string, Record<string, string>>} [keys]  { groq: { key: '…' } }
 * @property {boolean} [dev]                        also on with runtime.env.YUZU_DEV === '1' (never on Workers or with NODE_ENV=production)
 * @property {Source[]} [sources]                   extra knowledge sources
 * @property {(Provider|ChainEntry)[]} [providers]  a fixed chain (tests)
 * @property {Mailer} [mailer]
 * @property {string} [mailFrom]
 * @property {(lead: Record<string, unknown>) => unknown} [onLead]  errors are logged only
 * @property {(request: YuzuRequest) => Promise<string|null>|string|null} [country]  authoritative when set
 * @property {unknown} [catalog]                    parsed providers.json (tests)
 * @property {string} [promptText]                  the system prompt template (tests)
 * @property {unknown[]} [packs]                    parsed packs (tests)
 * @property {(host: string) => string[]|Promise<string[]>} [webhookResolver]
 * @property {(host: string) => string[]|Promise<string[]>} [crawlResolver]
 * @property {string} [publicPath]                  default '/yuzu/'
 * @property {string} [adminPath]                   default '/yuzu-admin/'
 * @property {{ auth?: Auth, crawler?: Record<string, unknown> }} [admin]
 */

/**
 * @typedef {object} YuzuApp
 * @property {() => Promise<number>} install
 * @property {(request: Request, info?: { ip?: string, https?: boolean, country?: string|null }) => Promise<Response>} handle
 * @property {(request: YuzuRequest) => Promise<YuzuResponse>} api
 * @property {(request: YuzuRequest) => Promise<YuzuResponse>} admin
 * @property {(opts?: ScheduledOptions) => Promise<Record<string, unknown>>} scheduled
 * @property {() => Promise<Yuzu>} scope
 * @property {() => Promise<void>} close
 * @property {string} publicPath
 * @property {string} adminPath
 * @property {Runtime} runtime
 * @property {string} version
 */

/**
 * '/' + path without surrounding slashes + '/' ('/' for the root).
 * @param {unknown} p
 * @param {string} fallback
 * @returns {string}
 */
export function normalisePath(p, fallback) {
  const s = typeof p === 'string' && phpTrim(p) !== '' ? phpTrim(p) : fallback;
  const inner = phpTrim(s, '/');
  return inner === '' ? '/' : '/' + inner + '/';
}

/**
 * Whether dev mode is on (spec 19 item 29): the option or YUZU_DEV=1, never on a Worker and
 * never with NODE_ENV=production (an error, so a live site can't start in dev mode).
 * @param {YuzuOptions} options
 * @returns {boolean}
 */
export function devMode(options) {
  const runtime = options.runtime;
  const wanted = options.dev === true || (runtime.name !== 'worker' && runtime.env.YUZU_DEV === '1');
  if (!wanted) {
    return false;
  }
  if (runtime.name === 'worker') {
    return false;
  }
  if (runtime.env.NODE_ENV === 'production') {
    throw new InvalidArgumentError('Yuzu: dev mode is refused with NODE_ENV=production');
  }
  return true;
}

/**
 * @param {YuzuOptions} options
 * @returns {YuzuApp}
 */
export function createYuzu(options) {
  if (options === null || typeof options !== 'object') {
    throw new InvalidArgumentError('Yuzu: createYuzu() needs an options object');
  }
  if (typeof options.secret !== 'string' || options.secret === '') {
    throw new InvalidArgumentError('Yuzu: "secret" is required');
  }
  if (byteLength(options.secret) < 32) {
    throw new InvalidArgumentError('Yuzu: "secret" must be at least 32 bytes (64 hex characters recommended)');
  }
  const runtime = options.runtime;
  if (runtime === null || typeof runtime !== 'object' || typeof runtime.now !== 'function') {
    throw new InvalidArgumentError('Yuzu: "runtime" is required: nodeRuntime(), the Worker runtime or testRuntime()');
  }
  if (options.database === null || typeof options.database !== 'object') {
    throw new InvalidArgumentError('Yuzu: "database" is required: sqlite(), mysql(), postgres() or d1()');
  }
  const dev = devMode(options);
  const publicPath = normalisePath(options.publicPath, '/yuzu/');
  const adminPath = normalisePath(options.adminPath, '/yuzu-admin/');
  const log = runtime.log;

  /** @type {Promise<Shared>|null} */
  let sharedPromise = null;
  const shared = () => {
    sharedPromise ??= (async () => {
      const db = await options.database;
      const [crypto, catalog, packs, promptText, zones] = await Promise.all([
        Crypto.create(options.secret),
        options.catalog !== undefined ? new Catalog(options.catalog) : Catalog.load(runtime.resources),
        options.packs !== undefined ? new Packs(options.packs) : Packs.load(runtime.resources),
        options.promptText !== undefined ? options.promptText : runtime.resources.text('prompts/system.txt'),
        loadZones(runtime.resources).catch(() => null),
      ]);
      /** @type {Shared} */
      const s = {
        runtime,
        db,
        store: new Store(db, { now: runtime.now, randomBytes: runtime.randomBytes, normalisePhone: Phone.normalise }),
        crypto,
        catalog,
        packs,
        promptText,
        zones,
        dev,
        config: isPlainObject(options.config) ? /** @type {Record<string, unknown>} */ (options.config) : {},
        keys: isPlainObject(options.keys) ? /** @type {Record<string, Record<string, string>>} */ (options.keys) : {},
        sources: Array.isArray(options.sources) ? options.sources : [],
        providers: Array.isArray(options.providers) ? options.providers : null,
        mailer: typeof options.mailer === 'function' ? options.mailer : null,
        mailFrom: typeof options.mailFrom === 'string' ? options.mailFrom : null,
        onLead: typeof options.onLead === 'function' ? options.onLead : null,
        country: typeof options.country === 'function' ? options.country : null,
        webhookResolver: typeof options.webhookResolver === 'function' ? options.webhookResolver : null,
        crawlResolver: typeof options.crawlResolver === 'function' ? options.crawlResolver : null,
        publicPath,
        adminPath,
        admin: isPlainObject(options.admin) ? /** @type {Shared['admin']} */ (options.admin) : {},
      };
      return s;
    })();
    // A failed start (database down) is retried on the next request
    sharedPromise.catch(() => {
      sharedPromise = null;
    });
    return sharedPromise;
  };

  const scope = async () => Yuzu.create(await shared());

  /** @type {Promise<number>|null} */
  let installed = null;

  /** @type {YuzuApp} */
  const app = {
    publicPath,
    adminPath,
    runtime,
    version: VERSION,

    async install() {
      const s = await shared();
      const version = await new Schema(s.db).migrate();
      installed = Promise.resolve(version);
      return version;
    },

    scope,

    async api(request) {
      try {
        const yuzu = await scope();
        return await (await yuzu.api()).handle(request);
      } catch (e) {
        // The missing-template hint is a fixed text (no visitor data): show it as PHP does
        log('error', e instanceof Error && e.message === MISSING_TEMPLATE ? MISSING_TEMPLATE : 'public API could not start (' + errorClass(e) + ')');
        return serverError();
      }
    },

    async admin(request) {
      try {
        const yuzu = await scope();
        const admin = await yuzu.admin();
        return await admin.handle(request);
      } catch (e) {
        log('error', 'admin API could not start (' + errorClass(e) + ')');
        return serverError();
      }
    },

    async handle(request, info = {}) {
      const head = request.method.toUpperCase() === 'HEAD';
      try {
        const pathname = rawPathname(request.url);
        const adminBare = adminPath.length > 1 ? adminPath.slice(0, -1) : adminPath;
        const opts = { ip: info.ip ?? '0.0.0.0', https: info.https ?? false, country: info.country ?? null };
        // The more specific path first, so a public path inside the admin one (or the reverse) works
        const tryAdmin = () => adminPath !== '/' && pathname === adminBare
          ? redirect(adminPath)
          : null;
        const bare = tryAdmin();
        if (bare !== null) {
          return toWebResponse(bare, { head });
        }
        const order = adminPath.length >= publicPath.length
          ? /** @type {const} */ (['admin', 'public'])
          : /** @type {const} */ (['public', 'admin']);
        for (const which of order) {
          const base = which === 'admin' ? adminPath : publicPath;
          if (pathname.startsWith(base)) {
            const yreq = await fromWebRequest(request, { ...opts, basePath: base === '/' ? '' : base.slice(0, -1) });
            const res = which === 'admin' ? await app.admin(yreq) : await app.api(yreq);
            return toWebResponse(res, { head });
          }
        }
        return toWebResponse(notFound(), { head });
      } catch (e) {
        log('error', 'request failed (' + errorClass(e) + ')');
        return toWebResponse(serverError(), { head });
      }
    },

    async scheduled(opts = {}) {
      const s = await shared();
      return scheduled(s, scope, opts, async () => {
        installed ??= new Schema(s.db).migrate();
        try {
          await installed;
        } catch (e) {
          installed = null;
          throw e;
        }
      });
    },

    async close() {
      if (sharedPromise === null) {
        const db = await options.database;
        await db.close();
        return;
      }
      const s = await sharedPromise;
      await s.db.close();
    },
  };
  return app;
}

/**
 * The raw path of a URL's text (not normalised again).
 * @param {string} url
 * @returns {string}
 */
function rawPathname(url) {
  const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*([^?#]*)/.exec(url);
  const p = m !== null ? m[1] : url.replace(/[?#].*$/s, '');
  return p === '' ? '/' : p;
}

/** @param {string} location */
function redirect(location) {
  return new YuzuResponse(301, { Location: location, 'Cache-Control': 'no-store' });
}

function notFound() {
  return YuzuResponse.json(404, { ok: false, error: 'not_found', message: Messages.get('not_found', 'en'), links: [] })
    .withHeaders({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' });
}

function serverError() {
  return YuzuResponse.json(500, { ok: false, error: 'server_error', message: Messages.get('server_error', 'en'), links: [] })
    .withHeaders({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' });
}

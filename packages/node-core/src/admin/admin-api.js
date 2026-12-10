// @ts-check
/**
 * Port of Yuzu\Admin\AdminApi (packages/php-core/src/Admin/AdminApi.php): the admin panel's HTML
 * shell, admin.js / admin.css, fonts and the JSON API of spec/admin-api.md (v2). Build it with
 * Yuzu.admin().
 *
 * JavaScript-specific rules:
 * - Every handler is async (the store, the auth and WebCrypto are). Rows from the drivers are cast
 *   exactly where PHP casts them (MySQL and Postgres return BIGINT/COUNT/SUM as strings).
 * - The assets come from runtime.resources (`admin/admin.js`, `admin/admin.css`,
 *   `admin/fonts/<name>.woff2`), the synced copies of packages/admin, so both cores serve the
 *   same bytes, ETags and shell.
 * - The clock is the runtime's (epoch ms); "Y-m-d H:i:s" stamps are UTC (utcStamp()).
 * - Maps keyed by user data (lead fields, conversation ids) are Maps or null-prototype objects.
 */

import { AiSettingsForm } from './ai-settings-form.js';
import { PasswordAuth } from './password-auth.js';
import { SettingsForm } from './settings-form.js';
import { Router } from '../ai/router.js';
import { Settings } from '../config/settings.js';
import { sha256Hex } from '../http/api.js';
import { YuzuRequest } from '../http/request.js';
import { parseQuery } from '../http/request.js';
import { YuzuResponse } from '../http/response.js';
import { LeadStore } from '../leads/lead-store.js';
import { Phone } from '../leads/phone.js';
import { Catalog } from '../providers/catalog.js';
import { EndpointGuard } from '../providers/endpoint-guard.js';
import { Store } from '../store/store.js';
import { parseUrlComponent } from '../support/parse-url.js';
import { Crypto } from '../support/crypto.js';
import { phpValidateEmail } from '../support/email.js';
import { InvalidArgumentError, errorClass } from '../support/errors.js';
import {
  JSON_HEX_AMP,
  JSON_HEX_APOS,
  JSON_HEX_QUOT,
  JSON_HEX_TAG,
  JSON_UNESCAPED_SLASHES,
  phpJsonDecode,
  phpJsonEncode,
} from '../support/json.js';
import {
  PCRE,
  byteLength,
  isPlainObject,
  mbStrlen,
  mbSubstr,
  phpArrayUnique,
  phpBool,
  phpInt,
  phpNumberFormat,
  phpRound,
  phpRtrim,
  phpString,
  phpTrim,
  timingSafeEqual,
  utcStamp,
  parseUtcStamp,
} from '../support/php.js';
import { Text } from '../support/text.js';
import { VERSION } from '../yuzu.js';

/** @typedef {import('../yuzu.js').Yuzu} Yuzu */
/** @typedef {import('./auth.js').Auth} Auth */
/** @typedef {import('../ai/chain-entry.js').ChainEntry} ChainEntry */
/** @typedef {import('../ai/price.js').Price} Price */
/** @typedef {import('../providers/provider.js').Provider} Provider */
/** @typedef {import('../providers/result.js').Result} Result */
/** @typedef {Record<string, any>} Body */
/** @typedef {Record<string, unknown>} Query */
/**
 * @typedef {(request: YuzuRequest, body: Body, query: Query, id: number|null) => Promise<YuzuResponse>} Handler
 */

const MAX_PER_PAGE = 100;
const CRAWL_STEP_SECONDS = 8.0;
const CRAWL_BUSY_SECONDS = 120;
const FONTS = Object.freeze(['archivo-latin.woff2', 'space-grotesk-latin.woff2', 'jetbrains-mono-latin.woff2']);

/** @type {Readonly<Record<string, string>>} */
const MESSAGES = Object.freeze({
  unauthorized: 'Please log in.',
  forbidden: 'This request was refused. Reload the page and try again.',
  wrong_password: 'Wrong password.',
  wrong_code: 'That setup code is not right.',
  setup_done: 'The panel is already set up. Log in with the password.',
  invalid: 'Check the highlighted fields.',
  not_found: 'Not found.',
  method_not_allowed: 'That method is not allowed here.',
  rate_limited: 'Too many attempts. Try again later.',
  busy: 'A crawl is already running.',
  server_error: 'Something went wrong on the server. Try again.',
  confirm_required: 'Confirm paid AI and its monthly budget to save this.',
  paid_off: 'Paid AI is off. Turn it on in AI mode, with a budget, first.',
});

const ADVICE = "Yuzu's costs are estimates. Also set a monthly spending limit in each provider's dashboard: that is the real safety net.";

/** route => [method, handler name][] (PHP's ROUTES, in its order); "{id}" matches a numeric id. */
const ROUTES = new Map(/** @type {[string, [string, string][]][]} */ ([
  ['session', [['GET', 'session']]],
  ['setup', [['POST', 'setup']]],
  ['login', [['POST', 'login']]],
  ['logout', [['POST', 'logout']]],
  ['password', [['POST', 'password']]],
  ['overview', [['GET', 'overview']]],
  ['keys', [['GET', 'keys'], ['PUT', 'saveKey']]],
  ['keys/test', [['POST', 'testKey']]],
  ['keys/models', [['POST', 'keyModels']]],
  ['ai', [['GET', 'ai'], ['PUT', 'saveAi']]],
  ['ai/chain', [['PUT', 'saveChain']]],
  ['settings', [['GET', 'settings'], ['PUT', 'saveSettings']]],
  ['facts', [['GET', 'facts'], ['POST', 'createFact']]],
  ['facts/{id}', [['PUT', 'updateFact'], ['DELETE', 'deleteFact']]],
  ['knowledge', [['GET', 'knowledge']]],
  ['knowledge/crawl', [['POST', 'crawlStart']]],
  ['knowledge/crawl/step', [['POST', 'crawlStep']]],
  ['knowledge/documents', [['DELETE', 'deleteDocument']]],
  ['knowledge/search', [['POST', 'search']]],
  ['conversations', [['GET', 'conversations']]],
  ['conversations/{id}', [['GET', 'conversation'], ['DELETE', 'deleteConversation']]],
  ['unanswered', [['GET', 'unanswered']]],
  ['usage', [['GET', 'usage']]],
  ['leads', [['GET', 'leads']]],
  ['leads/{id}', [['GET', 'lead'], ['PUT', 'updateLead'], ['DELETE', 'deleteLead']]],
  ['leads/export.csv', [['GET', 'exportLeads']]],
  ['leads/test-notify', [['POST', 'testNotify']]],
  ['leads/webhook-key', [['POST', 'regenerateWebhookKey']]],
  ['packs', [['GET', 'packs']]],
  ['privacy/find', [['POST', 'privacyFind']]],
  ['privacy/export', [['POST', 'privacyExport']]],
  ['privacy/erase', [['POST', 'privacyErase']]],
  ['privacy/policy-text', [['GET', 'policyText']]],
]));

/** Routes that work without a session (and without a CSRF token). */
const PUBLIC_ROUTES = Object.freeze(['session', 'setup', 'login']);

/** Routes that only exist with the built-in password login. */
const PASSWORD_ROUTES = Object.freeze(['setup', 'login', 'logout', 'password']);

/** `\s` with /u (PCRE2 UCP), for the key and topic checks. */
const U_SPACE = new RegExp(PCRE.U_SPACE, 'u');
const U_SPACES = new RegExp(PCRE.U_SPACE + '+', 'gu');

export class AdminApi {
  /** Fixed AED per USD peg, for the panel (spec/v0.2.md conventions). */
  static AED_RATE = 3.6725;
  /** Tokens assumed for one answer when estimating its cost (spec/v0.2.md 6.1). */
  static ANSWER_INPUT_TOKENS = 3500;
  static ANSWER_OUTPUT_TOKENS = 500;

  /** @type {Yuzu} */ #yuzu;
  /** @type {Auth} */ #auth;
  /** @type {string} */ #publicApi;
  /** @type {string} */ #path;
  /** @type {Record<string, unknown>} */ #crawlerOptions;
  /** @type {string} */ #assetsDir;

  /**
   * @param {Yuzu} yuzu
   * @param {Auth} auth
   * @param {string} [publicApi]
   * @param {string} [path]
   * @param {Record<string, unknown>} [crawlerOptions]
   * @param {string} [assetsDir] resources folder of the admin assets (default `admin`)
   */
  constructor(yuzu, auth, publicApi = '/yuzu/', path = '/yuzu-admin/', crawlerOptions = {}, assetsDir = 'admin') {
    this.#yuzu = yuzu;
    this.#auth = auth;
    this.#publicApi = publicApi;
    this.#path = path;
    this.#crawlerOptions = crawlerOptions;
    this.#assetsDir = phpTrim(assetsDir, '/');
  }

  /**
   * @param {YuzuRequest} request
   * @returns {Promise<YuzuResponse>}
   */
  async handle(request) {
    let path = request.path;
    /** @type {Query} */
    let query = /** @type {Query} */ (request.query ?? {});
    const q = path.indexOf('?');
    if (q !== -1) {
      const fromPath = /** @type {Query} */ (parseQuery(path.slice(q + 1)));
      // array_merge($fromPath, $query): the request's own query wins
      query = Object.assign(Object.create(null), fromPath, query);
      path = path.slice(0, q);
    }
    path = '/' + phpTrim(path, '/');

    /** @type {YuzuResponse} */
    let response;
    try {
      if (path === '/' || path === '/index.html') {
        return await this.#shell(request);
      }
      if (path === '/admin.js' || path === '/admin.css') {
        return await this.#asset(request, path.slice(1));
      }
      if (path.startsWith('/fonts/')) {
        return await this.#font(request, path.slice(7));
      }
      if (!path.startsWith('/api/')) {
        response = this.#error(404, 'not_found');
      } else {
        response = await this.#api(request, path.slice(5), query);
      }
    } catch (e) {
      // Never leak details to the browser; the class name only goes to the log
      this.#log('error', 'Yuzu admin: ' + errorClass(e));
      response = this.#error(500, 'server_error');
    }
    return response.withHeaders({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    });
  }

  /**
   * A cell a spreadsheet won't run as a formula: cells starting with = + - (at sign), tab or CR get a leading quote.
   * @param {unknown} v
   * @returns {string}
   */
  static csvCell(v) {
    const s = v === null || v === undefined ? '' : phpString(v);
    return s !== '' && '=+-@\t\r'.includes(s[0]) ? "'" + s : s;
  }

  // ------------------------------------------------------------------ routing

  /**
   * @param {YuzuRequest} request
   * @param {string} route
   * @param {Query} query
   * @returns {Promise<YuzuResponse>}
   */
  async #api(request, route, query) {
    /** @type {number|null} */
    let id = null;
    const m = /^(facts|conversations|leads)\/([0-9]{1,18})\n?$/.exec(route);
    if (m !== null) {
      route = m[1] + '/{id}';
      id = phpInt(m[2]);
    }
    const methods = ROUTES.get(route) ?? null;
    if (methods === null || (PASSWORD_ROUTES.includes(route) && !(this.#auth instanceof PasswordAuth))) {
      return this.#error(404, 'not_found');
    }
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const pair = methods.find(([verb]) => verb === method);
    if (pair === undefined) {
      return this.#error(405, 'method_not_allowed').withHeader('Allow', methods.map(([verb]) => verb).join(', '));
    }

    const write = method !== 'GET';
    if (write && !this.#originAllowed(request)) {
      return this.#error(403, 'forbidden');
    }
    if (!PUBLIC_ROUTES.includes(route)) {
      if ((await this.#auth.user(request)) === null) {
        return this.#error(401, 'unauthorized');
      }
      if (write && !(await this.#auth.csrfValid(request))) {
        return this.#error(403, 'forbidden');
      }
    }

    /** @type {Body} */
    let body = {};
    if (write) {
      const json = request.json();
      // A top-level JSON list is read as PHP reads a list: no named fields
      body = Array.isArray(json) ? listBody(json) : /** @type {Body} */ (json);
    }
    const handler = /** @type {Record<string, Handler>} */ (/** @type {unknown} */ (this.#handlers()))[pair[1]];
    return handler(request, body, query, id);
  }

  /** @returns {Record<string, Handler>} */
  #handlers() {
    return {
      session: (r) => this.#session(r),
      setup: (r, b) => this.#setup(r, b),
      login: (r, b) => this.#login(r, b),
      logout: (r) => this.#logout(r),
      password: (r, b) => this.#password(r, b),
      overview: (r) => this.#overview(r),
      keys: () => this.#keys(),
      saveKey: (r, b) => this.#saveKey(b),
      testKey: (r, b) => this.#testKey(b),
      keyModels: (r, b) => this.#keyModels(b),
      ai: () => this.#ai(),
      saveAi: (r, b) => this.#saveAi(b),
      saveChain: (r, b) => this.#saveChain(b),
      settings: () => this.#settings(),
      saveSettings: (r, b) => this.#saveSettings(b),
      facts: (r, b, q) => this.#facts(q),
      createFact: (r, b) => this.#createFact(b),
      updateFact: (r, b, q, id) => this.#updateFact(b, /** @type {number} */ (id)),
      deleteFact: (r, b, q, id) => this.#deleteFact(/** @type {number} */ (id)),
      knowledge: (r, b, q) => this.#knowledge(q),
      crawlStart: (r, b) => this.#crawlStart(b),
      crawlStep: () => this.#crawlStep(),
      deleteDocument: (r, b, q) => this.#deleteDocument(b, q),
      search: (r, b) => this.#search(b),
      conversations: (r, b, q) => this.#conversations(q),
      conversation: (r, b, q, id) => this.#conversation(/** @type {number} */ (id)),
      deleteConversation: (r, b, q, id) => this.#deleteConversation(/** @type {number} */ (id)),
      unanswered: (r, b, q) => this.#unanswered(q),
      usage: (r, b, q) => this.#usage(q),
      leads: (r, b, q) => this.#leads(q),
      lead: (r, b, q, id) => this.#lead(/** @type {number} */ (id)),
      updateLead: (r, b, q, id) => this.#updateLead(b, /** @type {number} */ (id)),
      deleteLead: (r, b, q, id) => this.#deleteLead(/** @type {number} */ (id)),
      exportLeads: (r, b, q) => this.#exportLeads(q),
      testNotify: () => this.#testNotify(),
      regenerateWebhookKey: () => this.#regenerateWebhookKey(),
      packs: () => this.#packs(),
      privacyFind: (r, b) => this.#privacyFind(b),
      privacyExport: (r, b) => this.#privacyExport(b),
      privacyErase: (r, b) => this.#privacyErase(b),
      policyText: () => this.#policyText(),
    };
  }

  /**
   * Writes must come from the admin's own page: a present Origin must match the Host, and a
   * browser's Sec-Fetch-Site must not say cross-site.
   * @param {YuzuRequest} request
   * @returns {boolean}
   */
  #originAllowed(request) {
    if (asciiLowerTrimless(phpString(request.header('sec-fetch-site'))) === 'cross-site') {
      return false;
    }
    const origin = request.header('origin');
    if (origin === null || origin === '') {
      return true;
    }
    const o = Text.origin(origin);
    let host = asciiLowerTrimless(phpTrim(phpString(request.header('host'))));
    if (o === null || host === '') {
      return false;
    }
    host = host.replace(/:(80|443)\n?$/, '');
    return timingSafeEqual(host, o.slice(o.indexOf('://') + 3));
  }

  /**
   * @param {number} status
   * @param {string} code
   * @param {Record<string, string>} [fields]
   * @param {Record<string, unknown>} [extra]
   * @returns {YuzuResponse}
   */
  #error(status, code, fields = {}, extra = {}) {
    /** @type {Record<string, unknown>} */
    const body = { ok: false, error: code, message: MESSAGES[code] ?? code };
    if (Object.keys(fields).length > 0) {
      body.fields = { ...fields };
    }
    // $body + $extra: keys already present win
    for (const [k, v] of Object.entries(extra)) {
      if (!Object.hasOwn(body, k)) {
        body[k] = v;
      }
    }
    return YuzuResponse.json(status, body);
  }

  /**
   * @param {Record<string, string>} fields
   * @returns {YuzuResponse}
   */
  #invalid(fields) {
    return this.#error(422, 'invalid', fields);
  }

  /**
   * @param {Record<string, unknown>} [data]
   * @returns {YuzuResponse}
   */
  static #ok(data = {}) {
    /** @type {Record<string, unknown>} */
    const out = { ok: true };
    for (const [k, v] of Object.entries(data)) {
      if (!Object.hasOwn(out, k)) {
        out[k] = v;
      }
    }
    return YuzuResponse.json(200, out);
  }

  // ------------------------------------------------------------------ shell and assets

  /**
   * @param {YuzuRequest} request
   * @returns {Promise<YuzuResponse>}
   */
  async #shell(request) {
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    if (method !== 'GET') {
      return this.#error(405, 'method_not_allowed').withHeader('Allow', 'GET, HEAD');
    }
    const config = {
      api: this.#path + 'api/',
      public_api: this.#publicApi,
      auth: this.#auth.mode(),
      version: VERSION,
    };
    const json = phpString(phpJsonEncode(config, JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT));
    const v = async (/** @type {string} */ file) => (await sha256Hex((await this.#read(file)) ?? new Uint8Array(0))).slice(0, 12);
    const e = (/** @type {string} */ s) => htmlSpecialChars(s, true);
    const html = '<!DOCTYPE html>' + '\n'
      + '<html lang="en"><head><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width, initial-scale=1">'
      + '<meta name="robots" content="noindex, nofollow">'
      + '<title>Yuzu admin</title>'
      + '<link rel="stylesheet" href="' + e(this.#path + 'admin.css?v=' + (await v('admin.css'))) + '">'
      + '</head><body>'
      + '<div id="yuzu-admin"></div>'
      + '<script type="application/json" id="yuzu-admin-config">' + json + '</script>'
      + '<script src="' + e(this.#path + 'admin.js?v=' + (await v('admin.js'))) + '" defer></script>'
      + '</body></html>';

    const api = this.#publicApi.startsWith('http') ? Text.origin(this.#publicApi) : null;
    const extra = api !== null ? ' ' + api : '';
    const csp = "default-src 'none'; script-src 'self'" + extra + "; style-src 'self' 'unsafe-inline'; connect-src 'self'" + extra + '; '
      + "img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

    return new YuzuResponse(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': csp,
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    }, request.method === 'HEAD' ? '' : html);
  }

  /**
   * @param {YuzuRequest} request
   * @param {string} file
   */
  #asset(request, file) {
    const type = file.endsWith('.js') ? 'application/javascript; charset=utf-8' : 'text/css; charset=utf-8';
    return this.#staticFile(request, file, type, 'public, max-age=300');
  }

  /**
   * Only the three bundled fonts (a fixed list: no user input reaches the resource path).
   * @param {YuzuRequest} request
   * @param {string} name
   */
  async #font(request, name) {
    if (!FONTS.includes(name)) {
      return this.#error(404, 'not_found').withHeaders({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    }
    return this.#staticFile(request, 'fonts/' + name, 'font/woff2', 'public, max-age=31536000, immutable');
  }

  /**
   * $file is always a fixed, code-defined name.
   * @param {YuzuRequest} request
   * @param {string} file
   * @param {string} type
   * @param {string} cache
   * @returns {Promise<YuzuResponse>}
   */
  async #staticFile(request, file, type, cache) {
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    if (method !== 'GET') {
      return this.#error(405, 'method_not_allowed').withHeaders({ Allow: 'GET, HEAD', 'Cache-Control': 'no-store' });
    }
    const content = await this.#read(file);
    if (content === null || content.length === 0) {
      return this.#error(404, 'not_found').withHeaders({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    }
    const etag = '"' + (await sha256Hex(content)).slice(0, 32) + '"';
    const headers = { 'Content-Type': type, ETag: etag, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' };
    if (request.header('if-none-match') === etag) {
      return new YuzuResponse(304, headers);
    }
    return new YuzuResponse(200, headers, request.method === 'HEAD' ? '' : content);
  }

  /**
   * @param {string} file
   * @returns {Promise<Uint8Array|null>}
   */
  async #read(file) {
    try {
      return await this.#yuzu.runtime().resources.bytes((this.#assetsDir !== '' ? this.#assetsDir + '/' : '') + file);
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------ session

  /** @param {YuzuRequest} request */
  async #session(request) {
    return AdminApi.#ok(await this.#sessionData(request));
  }

  /**
   * @param {YuzuRequest} request
   * @returns {Promise<Record<string, unknown>>}
   */
  async #sessionData(request) {
    const user = await this.#auth.user(request);
    const auth = this.#auth;
    return {
      auth: auth.mode(),
      authenticated: user !== null,
      setup_needed: auth instanceof PasswordAuth && (await auth.setupNeeded()),
      user,
      csrf: user !== null ? await auth.csrfToken(request) : null,
      version: VERSION,
      public_api: this.#publicApi,
    };
  }

  /**
   * @param {YuzuRequest} request
   * @param {{ error: string|null, cookie: string|null, value: string|null }} result
   * @param {boolean} withSession
   */
  async #authResult(request, result, withSession) {
    if (result.error !== null) {
      switch (result.error) {
        case 'rate_limited': return this.#rateLimited(request);
        case 'wrong_password': return this.#error(401, 'wrong_password');
        case 'wrong_code': return this.#error(401, 'wrong_code');
        case 'setup_done': return this.#error(409, 'setup_done');
        case 'unauthorized': return this.#error(401, 'unauthorized');
        case 'invalid': return this.#invalid({ password: 'Use at least ' + PasswordAuth.MIN_PASSWORD + ' characters (at most ' + PasswordAuth.MAX_PASSWORD + ').' });
        default: return this.#error(500, 'server_error');
      }
    }
    /** @type {Record<string, unknown>} */
    let data = {};
    if (withSession) {
      // The new cookie is not in this request yet: answer for the session it starts
      const headers = { ...request.headers, cookie: PasswordAuth.COOKIE + '=' + phpString(result.value) };
      data = await this.#sessionData(new YuzuRequest({
        method: request.method,
        path: request.path,
        headers,
        body: '',
        ip: request.ip,
        query: /** @type {any} */ (request.query),
        https: request.https,
        country: request.country,
      }));
    }
    return AdminApi.#ok(data).withHeader('Set-Cookie', phpString(result.cookie));
  }

  /** @param {YuzuRequest} request */
  async #rateLimited(request) {
    const auth = this.#auth;
    const wait = auth instanceof PasswordAuth ? Math.max(1, await auth.retryAfter(request)) : 60;
    return this.#error(429, 'rate_limited').withHeader('Retry-After', String(wait));
  }

  /** @returns {PasswordAuth} */
  #password_auth() {
    return /** @type {PasswordAuth} */ (this.#auth);
  }

  /** @param {YuzuRequest} request @param {Body} body */
  async #setup(request, body) {
    return this.#authResult(request, await this.#password_auth().setup(request, str(body.code ?? ''), str(body.password ?? '')), true);
  }

  /** @param {YuzuRequest} request @param {Body} body */
  async #login(request, body) {
    return this.#authResult(request, await this.#password_auth().login(request, str(body.password ?? '')), true);
  }

  /** @param {YuzuRequest} request */
  async #logout(request) {
    return AdminApi.#ok().withHeader('Set-Cookie', await this.#password_auth().logout(request));
  }

  /** @param {YuzuRequest} request @param {Body} body */
  async #password(request, body) {
    return this.#authResult(request, await this.#password_auth().changePassword(request, str(body.current ?? ''), str(body.password ?? '')), false);
  }

  // ------------------------------------------------------------------ overview

  /** @param {YuzuRequest} request */
  async #overview(request) {
    const yuzu = this.#yuzu;
    const settings = yuzu.settings();
    const store = yuzu.store();
    const router = await yuzu.router();
    const stats = await yuzu.index().stats();
    const facts = await store.countFacts();
    const now = this.#nowSec();

    let hasKey = false;
    /** @type {Set<string>} */
    const keyed = new Set();
    const catalog = yuzu.catalog();
    for (const [name, creds] of Object.entries(await settings.credentials(catalog.providerFields()))) {
      if (catalog.isSetUp(name, creds)) {
        hasKey = true;
        keyed.add(name);
      }
    }
    const siteName = trimStr(settings.get('site.name', ''));
    const checklist = [
      { id: 'site', done: siteName !== '' && siteName !== 'this website' && trimStr(settings.get('site.url', '')) !== '', label: 'Site name and address' },
      { id: 'key', done: hasKey, label: 'At least one AI key' },
      { id: 'knowledge', done: stats.documents > 0 || facts > 0, label: 'Site content indexed or facts added' },
      { id: 'contact', done: trimStr(settings.get('assistant.whatsapp', '')) !== '' || trimStr(settings.get('assistant.contact_url', '')) !== '', label: 'WhatsApp or contact page for hand-off' },
      { id: 'widget', done: await store.chatFromPageSince(utcStamp(now - 30 * 86400)), label: 'Widget added to the site' },
      { id: 'leads', done: settings.bool('leads.enabled', true) && (trimStr(settings.get('leads.notify_email', '')) !== '' || trimStr(settings.get('leads.webhook_url', '')) !== ''), label: 'Lead form and notifications' },
    ];

    const cap = settings.int('limits.per_provider_day', 900);
    const today = utcStamp(now).slice(0, 10) + ' 00:00:00';
    const budget = await this.#budgetStatus();
    const paidOn = (await yuzu.budget().paidAllowed()) && budget.state !== 'stopped';
    const chain = [];
    // Router.plan('chat'): the order a chat tries them in this mode (no settings change in this request)
    for (const e of router.plan('chat')) {
      const p = e.provider;
      const resting = await router.restingFor(e);
      const calls = await store.successfulCallsSince(p.provider(), p.model(), today);
      const paid = e.billing === 'paid';
      chain.push({
        provider: p.provider(),
        model: p.model(),
        label: e.label !== '' && e.label !== e.slot() ? e.label : this.#label(p),
        billing: paid ? 'paid' : 'free',
        price: priceArray(e.price),
        geo_only: e.restrictedRegions.length > 0,
        status: resting > 0 ? 'resting' : (paid ? (paidOn ? 'ok' : 'paused') : (cap > 0 && calls >= cap ? 'capped' : 'ok')),
        resting_for: resting,
        calls_today: calls,
        cap_today: paid ? 0 : cap,
      });
    }
    const skipped = [...(await yuzu.skippedProviders())];
    for (const entry of yuzu.chain()) {
      const en = asRecord(entry);
      const name = phpString(en.provider ?? '');
      const p = catalog.provider(name);
      if (p !== null && isEmptyValue(p.restricted_regions) && !keyed.has(name) && (en.enabled === undefined || en.enabled === null || phpBool(en.enabled))) {
        skipped.push(name + ':' + phpString(en.model ?? '') + ': no key');
      }
    }

    const week = await store.activitySince(utcStamp(now - 7 * 86400));
    const publicApi = this.#absolutePublicApi(request);
    const status = budget;

    return AdminApi.#ok({
      ready: router.ready(),
      enabled: settings.bool('enabled', true),
      checklist,
      chain,
      skipped: phpArrayUnique(skipped),
      budget: {
        mode: yuzu.aiMode(),
        state: status.state,
        monthly_usd: status.budget_usd,
        spent_usd: status.spent_usd,
        percent: status.percent,
        resets_at: status.resets_at,
        resets_local: status.resets_local,
        // status().state ignores the confirmation (P3 notes): shown apart
        confirmed: yuzu.budget().confirmed(),
        paid_allowed: await yuzu.budget().paidAllowed(),
      },
      week: {
        conversations: week.conversations,
        messages: week.messages,
        unanswered: week.unanswered,
        thumbs_up: week.thumbs_up,
        thumbs_down: week.thumbs_down,
        fallback_rate: week.chat_answers > 0 ? phpRound(week.chat_fallbacks / week.chat_answers, 4) : 0,
        leads: week.leads,
      },
      knowledge: {
        documents: stats.documents,
        chunks: stats.chunks,
        facts,
        languages: { ...stats.languages },
        last_crawl: nonEmpty(await store.meta('crawl_finished_at')) ?? stats.last_fetched,
      },
      embed: '<script src="' + htmlSpecialChars(publicApi + 'widget.js', false) + '" defer></script>',
    });
  }

  /** @param {YuzuRequest} request */
  #absolutePublicApi(request) {
    const api = this.#publicApi;
    if (api.startsWith('/') && !api.startsWith('//')) {
      const host = asciiLowerTrimless(phpTrim(phpString(request.header('host'))));
      if (host !== '' && /^[a-z0-9.-]+(:[0-9]{1,5})?\n?$|^\[[0-9a-f:.]+\](:[0-9]{1,5})?\n?$/.test(host)) {
        return (request.https ? 'https' : 'http') + '://' + host + api;
      }
    }
    return api;
  }

  /** @param {Provider} p */
  #label(p) {
    const catalog = this.#yuzu.catalog();
    const provider = catalog.provider(p.provider());
    const model = catalog.model(p.provider(), p.model());
    if (provider === null) {
      return p.slot();
    }
    return phpString(provider.label ?? p.provider()) + ' · ' + phpString(model?.label ?? p.model());
  }

  // ------------------------------------------------------------------ keys

  async #keys() {
    const yuzu = this.#yuzu;
    const settings = yuzu.settings();
    const catalog = yuzu.catalog();
    /** @type {Set<string>} */
    const inChain = new Set();
    for (const entry of yuzu.chain()) {
      const en = asRecord(entry);
      if (en.enabled === undefined || en.enabled === null || phpBool(en.enabled)) {
        inChain.add(phpString(en.provider ?? ''));
      }
    }
    const all = await settings.credentials(catalog.providerFields());
    const selfHosted = settings.strictTrue('ai.custom.self_hosted');
    const providers = [];
    for (const [name, p] of Object.entries(catalog.providers())) {
      const billing = phpString(catalog.billing(name));
      const plan = billing === 'plan' ? (settings.get('ai.plans.' + name) === 'paid' ? 'paid' : 'free') : null;
      const credentials = [];
      for (const field of phpList(p.credentials ?? ['key'])) {
        credentials.push(await this.#credential(name, phpString(field)));
      }
      const freeTier = billing === 'free' || plan === 'free';
      /** @type {Record<string, string>} */
      const recommended = {};
      for (const [k, v] of Object.entries(isPlainObject(p.recommended) ? p.recommended : {})) {
        if (typeof v === 'string') {
          recommended[k] = v;
        }
      }
      providers.push({
        provider: name,
        label: phpString(p.label ?? name),
        billing,
        plan,
        tags: billing === 'free' ? ['free'] : billing === 'paid' ? (name === 'custom' && selfHosted ? ['free'] : ['paid']) : ['free', 'paid'],
        free: phpBool(p.free ?? false),
        billed_note: phpString(p.billed_note ?? ''),
        data_note: phpString(p.data_note ?? ''),
        terms_url: phpString(p.terms_url ?? ''),
        signup_url: phpString(p.signup_url ?? ''),
        limits_note: phpString(p.limits_note ?? ''),
        key_prefix: p.key_prefix !== undefined && p.key_prefix !== null ? phpString(p.key_prefix) : null,
        account_pattern: p.account_pattern !== undefined && p.account_pattern !== null ? phpString(p.account_pattern) : null,
        endpoint_pattern: p.endpoint_pattern !== undefined && p.endpoint_pattern !== null ? phpString(p.endpoint_pattern) : null,
        credentials,
        set_up: catalog.isSetUp(name, all[name] ?? {}),
        in_chain: inChain.has(name),
        recommended,
        models_loadable: typeof p.models_endpoint === 'string' && p.models_endpoint !== '',
        geo_restricted: freeTier ? phpList(p.restricted_regions ?? []).map((x) => phpString(x)) : [],
      });
    }
    const paid = await yuzu.budget().paidAllowed();
    return AdminApi.#ok({
      mode: yuzu.aiMode(),
      paid_allowed: paid,
      allow_paid: paid,
      providers,
    });
  }

  /**
   * One credential as the panel sees it: never a raw key. The two address fields (endpoint,
   * base_url) are addresses, not secrets, and are shown in full (spec/v0.2.md 1.2).
   * @param {string} provider
   * @param {string} field
   */
  async #credential(provider, field) {
    const c = await this.#yuzu.settings().credential(provider, field);
    const address = field === 'endpoint' || field === 'base_url';
    return {
      field,
      set: c.value !== null,
      masked: c.value !== null ? (address ? c.value : Crypto.mask(c.value)) : null,
      source: c.source,
      optional: this.#yuzu.catalog().optionalFields(provider).includes(field),
    };
  }

  /** @param {Body} body */
  async #saveKey(body) {
    const name = str(body.provider ?? '');
    const field = str(body.field ?? '');
    const p = name !== '' ? this.#yuzu.catalog().provider(name) : null;
    if (p === null) {
      return this.#invalid({ provider: 'Unknown provider.' });
    }
    if (!phpList(p.credentials ?? ['key']).includes(field)) {
      return this.#invalid({ field: 'Unknown field for this provider.' });
    }
    if (typeof body.value !== 'string') {
      return this.#invalid({ value: 'Paste the key.' });
    }
    const current = await this.#yuzu.settings().credential(name, field);
    if (current.source === 'env' || current.source === 'host') {
      return this.#invalid({ value: current.source === 'env'
        ? 'This value comes from an environment variable on the server; change it there.'
        : 'This value is set in the site configuration; change it there.' });
    }
    let value = phpTrim(body.value);
    const label = phpString(p.label ?? name);
    if (value !== '') {
      if (U_SPACE.test(value)) {
        return this.#invalid({ value: 'Remove the spaces or line breaks inside the key.' });
      }
      if (byteLength(value) > 400) {
        return this.#invalid({ value: 'That is too long for a key (400 characters at most).' });
      }
      if (!/^[!-~]+$/.test(value)) {
        return this.#invalid({ value: 'Keys only contain plain letters, digits and symbols.' });
      }
      if (field === 'account') {
        const pattern = phpString(p.account_pattern ?? '^[A-Za-z0-9_-]{1,64}$');
        if (!Catalog.matches(pattern, value)) {
          return this.#invalid({ value: "That doesn't look like a " + label + ' account ID.' });
        }
      }
      if (field === 'endpoint') {
        // Azure: only the three Azure host suffixes (providers.json endpoint_pattern); stored without a trailing slash
        value = phpRtrim(value, '/');
        const pattern = phpString(p.endpoint_pattern ?? '');
        if (pattern === '' || !Catalog.matches(pattern, value)) {
          return this.#invalid({ value: 'Use your Azure endpoint, like https://my-resource.openai.azure.com' });
        }
      }
      if (field === 'base_url') {
        value = EndpointGuard.normalise(value);
        const reason = await this.#yuzu.endpointGuard().check(value);
        if (reason !== null) {
          return this.#invalid({ value: guardMessage(reason) });
        }
      }
    }
    await this.#yuzu.settings().saveKey(name, field, value);

    /** @type {Record<string, unknown>} */
    const data = { credential: await this.#credential(name, field) };
    const prefix = phpString(p.key_prefix ?? '');
    if (value !== '' && field === 'key' && prefix !== '' && !value.startsWith(prefix)) {
      data.warning = label + ' keys usually start with ' + prefix;
    }
    return AdminApi.#ok(data);
  }

  /**
   * Key test (spec/v0.2.md 1.8). A free model gets one tiny completion. Anything that could be
   * billed is checked through the provider's models list only (free): a paid key test never sends
   * a completion. With "answer": true, one completion goes through the Router's paid path (budget
   * hold), only while paid AI is allowed.
   * @param {Body} body
   */
  async #testKey(body) {
    const yuzu = this.#yuzu;
    const name = str(body.provider ?? '');
    const catalog = yuzu.catalog();
    const settings = yuzu.settings();
    const p = name !== '' ? catalog.provider(name) : null;
    if (p === null) {
      return this.#invalid({ provider: 'Unknown provider.' });
    }
    if (Object.hasOwn(body, 'answer') && typeof body.answer !== 'boolean') {
      return this.#invalid({ answer: 'Choose true or false.' });
    }
    const answer = body.answer === true;
    const label = phpString(p.label ?? name);
    const plans = asRecord(settings.get('ai.plans', {}));
    const selfHosted = settings.strictTrue('ai.custom.self_hosted');

    let model = '';
    for (const e of yuzu.chain()) {
      const en = asRecord(e);
      if (en.provider === name) {
        model = phpString(en.model ?? '');
        break;
      }
    }
    if (model === '') {
      const rec = asRecord(p.recommended ?? {});
      const plan = (plans[name] ?? 'free') === 'paid' ? 'paid' : 'free';
      const first = Array.isArray(p.models) && p.models.length > 0 ? asRecord(p.models[0]).id : undefined;
      model = phpString(rec[plan] ?? rec.free ?? rec.paid ?? first ?? '');
    }
    const fail = (/** @type {string} */ status, /** @type {string} */ message, /** @type {string|null} */ via = null) => AdminApi.#ok({ result: {
      ok: false, status, checked_via: via, model: model !== '' ? model : null, models: null, latency_ms: 0, message,
    } });

    const fields = catalog.providerFields();
    const creds = (await settings.credentials({ [name]: fields[name] ?? ['key'] }))[name] ?? {};
    if (!catalog.isSetUp(name, creds)) {
      return fail('no_key', 'No ' + label + ' key is saved yet.');
    }

    if (answer) {
      if (!(await yuzu.budget().paidAllowed())) {
        return this.#error(409, 'paid_off');
      }
      return this.#answerTest(name, label, model);
    }

    const cls = model !== '' && Catalog.MODEL_ID.test(model)
      ? catalog.classify(name, model, /** @type {any} */ (plans), selfHosted)
      : (catalog.billing(name) === 'paid' ? 'paid' : 'refused');
    if (cls === 'refused') {
      return fail('not_free', 'Model not free: ' + model + ' is not known to be free on ' + label + "'s free plan. If your account is on a paid plan, say so on this card.");
    }

    if (cls === 'free') {
      /** @type {string[]} */
      const skipped = [];
      const entries = await catalog.entries([{ provider: name, model }], { [name]: creds }, yuzu.transport(), {
        plans: /** @type {any} */ (plans),
        customSelfHosted: selfHosted,
        endpointGuard: yuzu.endpointGuard(),
        now: yuzu.runtime().now,
      }, skipped);
      const entry = entries[0] ?? null;
      if (entry === null) {
        const why = skipped.join(' ');
        if (why.includes('not known to be free')) {
          return fail('not_free', 'Model not free: ' + model + ' is not on a free plan.');
        }
        if (why.includes('account')) {
          return fail('bad_account', 'The ' + label + ' account ID is missing or not valid.');
        }
        if (why.includes('endpoint')) {
          return fail('endpoint', 'The ' + label + " address isn't allowed.");
        }
        return fail('unavailable', label + " can't be used right now.");
      }
      // A region-limited free tier (Gemini) is checked through its model list, not a completion
      if (entry.billing === 'free' && entry.restrictedRegions.length === 0) {
        return this.#completionTest(entry, label);
      }
    }
    return this.#listTest(name, label, creds);
  }

  /**
   * One tiny completion on a free entry, logged as purpose "test".
   * @param {ChainEntry} entry
   * @param {string} label
   */
  async #completionTest(entry, label) {
    const provider = entry.provider;
    const r = await provider.generate([{ role: 'user', content: 'Reply with OK' }], {
      max_tokens: 64,
      temperature: 0,
      connect_timeout: 5,
      timeout: 15,
    });
    try {
      await this.#yuzu.store().logUsage(r, 'test', false);
    } catch {
      // logging must not hide the result
    }
    // An empty reply with HTTP 200 still proves the key works
    const ok = r.ok || (r.status === 'malformed' && r.httpStatus === 200);
    if (ok) {
      await (await this.#yuzu.router()).clearRest(provider);
    }
    return AdminApi.#ok({ result: {
      ok,
      status: ok ? 'ok' : r.status,
      checked_via: 'answer',
      model: r.model,
      models: null,
      latency_ms: r.latencyMs,
      message: testMessage(r, ok, label),
    } });
  }

  /**
   * Paid (or possibly billed) providers: the models list only, which costs nothing. Providers
   * without a list (no_list) can't be checked without a paid call, so none is made.
   * @param {string} name
   * @param {string} label
   * @param {Record<string, string>} creds
   */
  async #listTest(name, label, creds) {
    const now = this.#yuzu.runtime().now;
    const start = now();
    const list = await this.#yuzu.modelLister().list(name, creds, true);
    const ms = phpInt(phpRound(now() - start));
    const status = phpString(list.status);
    if (list.ok) {
      const router = await this.#yuzu.router();
      for (const e of router.entries()) {
        if (e.provider.provider() === name) {
          await router.clearRest(e);
        }
      }
      const count = list.source === 'provider' ? list.items.length : null;
      return AdminApi.#ok({ result: {
        ok: true, status: 'ok', checked_via: 'models', model: null, models: count, latency_ms: ms,
        message: label + ' accepted the key' + (count !== null ? ' (' + count + ' models).' : '.'),
      } });
    }
    if (status === 'no_list') {
      return AdminApi.#ok({ result: {
        ok: false, status: 'no_list', checked_via: null, model: null, models: null, latency_ms: 0,
        message: label + ' has no free way to check a key, and Yuzu never makes a paid call just to test one. The key is checked by the first real answer.',
      } });
    }
    return AdminApi.#ok({ result: {
      ok: false, status, checked_via: 'models', model: null, models: null, latency_ms: ms,
      message: listMessage(status, label),
    } });
  }

  /**
   * "answer": true — one completion (≤ 16 tokens) through the Router, with a budget hold for paid entries.
   * @param {string} name
   * @param {string} label
   * @param {string} model
   */
  async #answerTest(name, label, model) {
    const yuzu = this.#yuzu;
    /** @type {ChainEntry|null} */
    let entry = null;
    for (const e of await yuzu.chainEntries()) {
      if (e.provider.provider() === name && (entry === null || e.provider.model() === model)) {
        entry = e;
      }
    }
    if (entry === null) {
      return AdminApi.#ok({ result: {
        ok: false, status: 'unavailable', checked_via: 'answer', model: null, models: null, latency_ms: 0,
        message: 'Add a ' + label + ' model to the AI order first.',
      } });
    }
    const limits = yuzu.settings().get('limits', {});
    const runtime = yuzu.runtime();
    const router = new Router([entry], yuzu.store(), /** @type {any} */ (isPlainObject(limits) ? limits : {}), yuzu.budget(), yuzu.aiMode(), { now: runtime.now, log: runtime.log });
    const r = await router.generate([{ role: 'user', content: 'Reply with OK' }], 'test', { max_output_tokens: 16, temperature: 0 });
    const ok = r.ok || (r.status === 'malformed' && r.httpStatus === 200);
    return AdminApi.#ok({ result: {
      ok,
      status: ok ? 'ok' : r.status,
      checked_via: 'answer',
      model: r.model !== '' ? r.model : entry.provider.model(),
      models: null,
      latency_ms: r.latencyMs,
      message: r.status === 'unavailable' ? 'Paid AI is paused (budget), so no test answer was made.' : testMessage(r, ok, label),
    } });
  }

  /**
   * Models for the picker (spec/v0.2.md 6.1): the provider's list (cached 24 h unless refresh)
   * or Yuzu's built-in one, with billing, price and the estimated cost of one answer.
   * @param {Body} body
   */
  async #keyModels(body) {
    const yuzu = this.#yuzu;
    const name = str(body.provider ?? '');
    const catalog = yuzu.catalog();
    const settings = yuzu.settings();
    const p = name !== '' ? catalog.provider(name) : null;
    if (p === null) {
      return this.#invalid({ provider: 'Unknown provider.' });
    }
    const fields = catalog.providerFields();
    const creds = (await settings.credentials({ [name]: fields[name] ?? ['key'] }))[name] ?? {};
    const list = await yuzu.modelLister().list(name, creds, body.refresh === true);
    if (list.status === 'unknown_provider') {
      return this.#invalid({ provider: 'Unknown provider.' });
    }
    const plans = asRecord(settings.get('ai.plans', {}));
    const selfHosted = settings.strictTrue('ai.custom.self_hosted');
    const owner = asRecord(settings.get('ai.prices', {}));
    const plan = catalog.billing(name) === 'plan' ? ((plans[name] ?? 'free') === 'paid' ? 'paid' : 'free') : null;
    /** @type {Record<string, string>} */
    const rec = {};
    for (const [k, v] of Object.entries(asRecord(p.recommended ?? {}))) {
      if (typeof v === 'string') {
        rec[k] = v;
      }
    }
    /** @type {string[]} */
    const recIds = plan !== null
      ? [rec[plan] ?? null].filter((x) => x !== null && phpBool(x)).map(String)
      : Object.values(rec);
    /** @type {Set<string>} */
    const inChain = new Set();
    for (const e of yuzu.chain()) {
      const en = asRecord(e);
      inChain.add(phpString(en.provider ?? '') + ':' + phpString(en.model ?? ''));
    }

    const items = [];
    for (const item of list.items) {
      const it = /** @type {Record<string, any>} */ (item);
      const id = phpString(it.id);
      const billing = catalog.classify(name, id, /** @type {any} */ (plans), selfHosted);
      const live = it.price_source === 'provider' && it.price !== null && typeof it.price === 'object' ? it.price : null;
      const price = billing === 'paid' ? catalog.price(name, id, /** @type {any} */ (owner), live) : null;
      let note = catalog.model(name, id)?.note ?? null;
      if (note === null && name === 'sambanova') {
        note = 'Preview model: SambaNova may remove it at short notice.';
      }
      items.push({
        id,
        label: phpString(it.label),
        billing,
        price: priceArray(price),
        est_answer_usd: billing === 'free' ? 0 : estAnswer(price),
        recommended: recIds.includes(id),
        in_chain: inChain.has(name + ':' + id),
        note: typeof note === 'string' ? note : null,
      });
    }

    /** @type {string|null} */
    let warning = null;
    if (!list.ok) {
      warning = list.status === 'no_list'
        ? phpString(p.label ?? name) + " doesn't publish a model list. Showing Yuzu's built-in list."
        : "Couldn't load the list (" + listReason(phpString(list.status)) + "). Showing Yuzu's built-in list.";
    }
    /** @type {Record<string, unknown>} */
    const data = {
      provider: name,
      source: list.source,
      status: list.status,
      fetched_at: list.fetched_at,
      prices_checked: catalog.pricesChecked(),
      answer_assumption: { input_tokens: AdminApi.ANSWER_INPUT_TOKENS, output_tokens: AdminApi.ANSWER_OUTPUT_TOKENS },
      plan,
      items,
      warning,
    };
    if (name === 'azure') {
      // "Based on": OpenAI's catalog prices, to prefill a deployment's price (no network)
      data.based_on = yuzu.modelLister().catalogItems('openai').filter((i) => /** @type {Record<string, unknown>} */ (i).price !== null);
    }
    if (name === 'custom') {
      data.self_hosted = selfHosted;
    }
    return AdminApi.#ok(data);
  }

  // ------------------------------------------------------------------ AI mode, budget, chain

  #aiForm() {
    const yuzu = this.#yuzu;
    return new AiSettingsForm(yuzu.settings(), yuzu.catalog(), yuzu.budget(), yuzu.store(), { now: yuzu.runtime().now });
  }

  /**
   * GET api/ai. Built from chainEntries() and aiMode() (fresh settings), never the cached router's
   * entries, so it is current right after a PUT.
   */
  async #ai() {
    const yuzu = this.#yuzu;
    const form = this.#aiForm();
    const v = /** @type {Record<string, any>} */ (await form.values());
    const settings = yuzu.settings();
    return AdminApi.#ok({
      mode: v.mode,
      modes: [...Settings.AI_MODES],
      locked: await form.locked(),
      paid_allowed: await yuzu.budget().paidAllowed(),
      budget: v.budget,
      status: await this.#budgetStatus(),
      plans: v.plans,
      prices: v.prices,
      custom: v.custom,
      geo: { trust_cloudflare: v.geo.trust_cloudflare, source: yuzu.geoSource() },
      chain: await this.#aiChain(),
      providers_used: await yuzu.enabledProviderLabels(),
      lead_email: phpString(settings.get('leads.notify_email', '')),
      prices_checked: yuzu.catalog().pricesChecked(),
      answer_assumption: { input_tokens: AdminApi.ANSWER_INPUT_TOKENS, output_tokens: AdminApi.ANSWER_OUTPUT_TOKENS },
      aed_rate: AdminApi.AED_RATE,
      advice: ADVICE,
    });
  }

  /** @param {Body} body */
  async #saveAi(body) {
    const form = this.#aiForm();
    const [clean, errors] = await form.validate(body);
    if (Object.keys(errors).length > 0) {
      return this.#invalid(errors);
    }
    const confirm = body.confirm === true;
    if (!confirm && (await form.needsConfirmation(clean))) {
      const budget = Object.hasOwn(clean, 'budget.monthly_usd')
        ? /** @type {number} */ (clean['budget.monthly_usd'])
        : AiSettingsForm.usd(this.#yuzu.settings().get('ai.budget.monthly_usd', 0));
      return this.#error(422, 'confirm_required', {
        confirm: 'Tick the box to confirm paid AI with a budget of US$' + phpNumberFormat(budget, 2, '.', '') + ' a month.',
      });
    }
    await form.save(clean, confirm);
    return this.#ai();
  }

  /** @param {Body} body */
  async #saveChain(body) {
    const result = await this.#aiForm().validateChain(body.chain ?? null);
    if (Object.keys(result.errors).length > 0) {
      return this.#invalid(result.errors);
    }
    await this.#yuzu.settings().save('chain', result.chain);
    return AdminApi.#ok({ chain: await this.#aiChain(), warnings: result.warnings });
  }

  /**
   * The configured chain in stored order (all entries, free and paid, with or without a key),
   * with what Yuzu makes of each one now.
   * @returns {Promise<Record<string, unknown>[]>}
   */
  async #aiChain() {
    const yuzu = this.#yuzu;
    const catalog = yuzu.catalog();
    const settings = yuzu.settings();
    /** @type {Map<string, ChainEntry>} */
    const built = new Map();
    for (const e of await yuzu.chainEntries()) {
      built.set(e.slot(), e);
    }
    /** @type {Map<string, string>} */
    const skipped = new Map();
    for (const s of await yuzu.skippedProviders()) {
      const at = s.indexOf(': ');
      if (at !== -1) {
        skipped.set(s.slice(0, at), s.slice(at + 2));
      }
    }
    const creds = await settings.credentials(catalog.providerFields());
    const plans = asRecord(settings.get('ai.plans', {}));
    const prices = asRecord(settings.get('ai.prices', {}));
    const selfHosted = settings.strictTrue('ai.custom.self_hosted');
    const customLabel = trimStr(settings.get('ai.custom.label', ''));
    const mode = yuzu.aiMode();
    const paidOn = (await yuzu.budget().paidAllowed()) && (await this.#budgetStatus()).state !== 'stopped';
    const geoNone = yuzu.geoSource() === 'none';
    const cap = settings.int('limits.per_provider_day', 900);
    const today = utcStamp(this.#nowSec()).slice(0, 10) + ' 00:00:00';
    const router = await yuzu.router();

    const out = [];
    for (const entry of yuzu.chain()) {
      if (!isPhpArray(entry)) {
        continue;
      }
      const en = asRecord(entry);
      const name = phpString(en.provider ?? '');
      const model = phpString(en.model ?? '');
      const slot = name + ':' + model;
      const enabled = en.enabled === undefined || en.enabled === null || phpBool(en.enabled);
      const p = catalog.provider(name);
      const e = built.get(slot) ?? null;
      const billing = e?.billing ?? (p !== null && Catalog.MODEL_ID.test(model) ? catalog.classify(name, model, /** @type {any} */ (plans), selfHosted) : 'refused');
      const providerLabel = name === 'custom' && customLabel !== '' ? customLabel : phpString(p?.label ?? name);
      const price = e?.price ?? (billing === 'paid' ? catalog.price(name, model, /** @type {any} */ (prices)) : null);
      const geoOnly = e !== null ? e.restrictedRegions.length > 0 : (billing === 'free' && catalog.restrictedRegions(name).length > 0);
      const setUp = p !== null && catalog.isSetUp(name, creds[name] ?? {});

      /** @type {string|null} */
      let reason = null;
      /** @type {string} */
      let status;
      const resting = e !== null ? await router.restingFor(e) : 0;
      if (!enabled) {
        status = 'disabled';
      } else if (!setUp) {
        status = 'skipped';
        reason = p === null ? 'unknown provider' : 'no key';
      } else if (e === null) {
        status = 'skipped';
        reason = skipped.get(slot) ?? 'not available';
      } else if (resting > 0) {
        status = 'resting';
      } else if (billing === 'paid') {
        status = mode !== 'free_only' && paidOn ? 'ok' : 'paused';
      } else {
        status = cap > 0 && (await yuzu.store().successfulCallsSince(name, model, today)) >= cap ? 'capped' : 'ok';
      }
      out.push({
        provider: name,
        model,
        label: e !== null && e.label !== e.slot() ? e.label : providerLabel + ' · ' + phpString(catalog.model(name, model)?.label ?? model),
        billing,
        enabled,
        set_up: setUp,
        price: priceArray(price),
        est_answer_usd: billing === 'free' ? 0 : estAnswer(price),
        geo_only: geoOnly,
        status,
        skip_reason: reason,
        resting_for: resting,
        note: geoOnly && geoNone
          ? 'Never used yet: no country source is configured in Yuzu (a host plugin may still provide one).'
          : null,
      });
    }
    return out;
  }

  /** Budget.status() in USD, plus the reset time in the site's time zone. */
  async #budgetStatus() {
    const s = await this.#yuzu.budget().status();
    const budget = phpInt(s.budget_micros);
    const spent = phpInt(s.spent_micros);
    return {
      month: s.month,
      budget_usd: usdOf(budget),
      spent_usd: usdOf(spent),
      reserved_usd: usdOf(phpInt(s.reserved_micros)),
      percent: budget > 0 ? phpRound(spent * 100 / budget, 1) : 0,
      state: s.state,
      warned_at: s.warned_at,
      stopped_at: s.stopped_at,
      resets_at: s.resets_at,
      resets_local: this.#localTime(phpString(s.resets_at)),
    };
  }

  /**
   * "2027-01-01 00:00:00" (UTC) => "2027-01-01 04:00 Asia/Dubai" in hours.timezone, or null for a
   * zone PHP doesn't know.
   * @param {string} utc
   * @returns {string|null}
   */
  #localTime(utc) {
    const zone = phpString(this.#yuzu.settings().get('hours.timezone', 'Asia/Dubai'));
    return localTime(utc, zone !== '' ? zone : 'UTC', this.#yuzu.zones());
  }

  // ------------------------------------------------------------------ settings

  #settingsForm() {
    return new SettingsForm(this.#yuzu.settings(), this.#yuzu.packs().ids(), { zones: this.#yuzu.zones() });
  }

  async #settings() {
    const form = this.#settingsForm();
    return AdminApi.#ok({ settings: await form.values(), locked: await form.locked(), webhook_key: await this.#yuzu.webhookKey().get() });
  }

  /** @param {Body} body */
  async #saveSettings(body) {
    const form = this.#settingsForm();
    const [clean, errors] = await form.validate(body);
    if (Object.keys(errors).length > 0) {
      return this.#invalid(errors);
    }
    await form.save(clean);
    return this.#settings();
  }

  // ------------------------------------------------------------------ facts

  /** @param {Query} query */
  async #facts(query) {
    const [page, perPage] = paging(query);
    const list = await this.#yuzu.store().facts((page - 1) * perPage, perPage, q(query));
    return AdminApi.#ok({
      items: list.items.map(factRow),
      total: phpInt(list.total),
      page,
      per_page: perPage,
    });
  }

  /** @param {Body} body */
  async #createFact(body) {
    const [values, errors] = validateFact(body, false);
    if (Object.keys(errors).length > 0) {
      return this.#invalid(errors);
    }
    // $values += [defaults]: the given values first, then the missing defaults
    const store = this.#yuzu.store();
    const id = await store.createFact(/** @type {any} */ ({ ...values, ...pickMissing({ lang: 'en', url: null, always: false, active: true }, values) }));
    return AdminApi.#ok({ fact: factRow(/** @type {Record<string, unknown>} */ (await store.fact(phpInt(id)))) });
  }

  /** @param {Body} body @param {number} id */
  async #updateFact(body, id) {
    const store = this.#yuzu.store();
    if ((await store.fact(id)) === null) {
      return this.#error(404, 'not_found');
    }
    const [values, errors] = validateFact(body, true);
    if (Object.keys(errors).length > 0) {
      return this.#invalid(errors);
    }
    await store.updateFact(id, /** @type {any} */ (values));
    return AdminApi.#ok({ fact: factRow(/** @type {Record<string, unknown>} */ (await store.fact(id))) });
  }

  /** @param {number} id */
  async #deleteFact(id) {
    return (await this.#yuzu.store().deleteFact(id)) ? AdminApi.#ok() : this.#error(404, 'not_found');
  }

  // ------------------------------------------------------------------ knowledge

  /** @param {Query} query */
  async #knowledge(query) {
    const [page, perPage] = paging(query);
    const list = await this.#yuzu.store().documents((page - 1) * perPage, perPage, q(query));
    const stats = await this.#yuzu.index().stats();
    return AdminApi.#ok({
      stats: { ...stats, languages: { ...stats.languages } },
      crawl: await this.#crawlStatus(),
      items: list.items.map((r) => ({
        url: phpString(r.url),
        title: phpString(r.title),
        lang: r.lang !== null && r.lang !== undefined ? phpString(r.lang) : null,
        chunks: phpInt(r.chunks),
        source: phpString(r.source),
        status: phpString(r.status),
        fetched_at: r.fetched_at !== null && r.fetched_at !== undefined ? phpString(r.fetched_at) : null,
      })),
      total: phpInt(list.total),
      page,
      per_page: perPage,
    });
  }

  /** @returns {Promise<Record<string, unknown>>} */
  async #crawlStatus() {
    if (trimStr(this.#yuzu.settings().get('site.url', '')) !== '') {
      try {
        return await (await this.#crawler()).status();
      } catch (e) {
        if (!(e instanceof InvalidArgumentError)) {
          throw e;
        }
        // site.url is not a valid address: report idle below
      }
    }
    const store = this.#yuzu.store();
    return {
      state: (await store.meta('crawl_state')) ?? 'idle',
      started_at: nonEmpty(await store.meta('crawl_started_at')),
      finished_at: nonEmpty(await store.meta('crawl_finished_at')),
      total: 0, queued: 0, done: 0, error: 0, skipped: 0,
    };
  }

  async #crawler() {
    const max = phpInt((await this.#yuzu.store().meta('admin_crawl_max_pages')) ?? 200);
    return this.#yuzu.crawler({ ...this.#crawlerOptions, max_pages: max > 0 ? max : 200 });
  }

  /** @param {Body} body */
  async #crawlStart(body) {
    const siteUrl = trimStr(this.#yuzu.settings().get('site.url', ''));
    if (siteUrl === '') {
      return this.#invalid({ 'site.url': 'Set the site address in Settings first.' });
    }
    const max = Object.hasOwn(body, 'max_pages') && body.max_pages !== null ? body.max_pages : 200;
    if (!Number.isInteger(max) || max < 1 || max > 2000) {
      return this.#invalid({ max_pages: 'Enter a whole number from 1 to 2000.' });
    }
    const store = this.#yuzu.store();
    if ((await store.meta('crawl_state')) === 'running') {
      const last = (await store.lastCrawlActivity()) ?? nonEmpty(await store.meta('crawl_started_at'));
      const at = last !== null ? parseUtcStamp(last) : null;
      if (last !== null && at !== null && at >= this.#nowSec() - CRAWL_BUSY_SECONDS) {
        return this.#error(409, 'busy', {}, { crawl: await this.#crawlStatus() });
      }
    }
    await store.setMeta('admin_crawl_max_pages', String(max));
    let crawler;
    try {
      crawler = await this.#crawler();
    } catch (e) {
      if (e instanceof InvalidArgumentError) {
        return this.#invalid({ 'site.url': 'The site address is not valid.' });
      }
      throw e;
    }
    await crawler.start();
    return AdminApi.#ok({ crawl: await crawler.status() });
  }

  async #crawlStep() {
    if (trimStr(this.#yuzu.settings().get('site.url', '')) === '') {
      return this.#invalid({ 'site.url': 'Set the site address in Settings first.' });
    }
    const crawler = await this.#crawler();
    const step = await crawler.step(CRAWL_STEP_SECONDS);
    return AdminApi.#ok({ step, crawl: await crawler.status() });
  }

  /** @param {Body} body @param {Query} query */
  async #deleteDocument(body, query) {
    const url = str(query.url ?? body.url ?? '');
    if (url === '' || byteLength(url) > 500 || !(await this.#yuzu.store().documentExists(url))) {
      return this.#error(404, 'not_found');
    }
    await this.#yuzu.index().remove(url);
    return AdminApi.#ok();
  }

  /** @param {Body} body */
  async #search(body) {
    const query = phpTrim(str(body.query ?? ''));
    if (query === '' || mbStrlen(query) > 300) {
      return this.#invalid({ query: 'Enter a question (at most 300 characters).' });
    }
    const items = [];
    for (const item of await this.#yuzu.index().search(query, 8)) {
      items.push({
        url: item.url,
        title: item.title,
        heading: item.heading,
        text: mbStrlen(item.text) > 300 ? mbSubstr(item.text, 0, 299) + '…' : item.text,
        score: item.score,
      });
    }
    return AdminApi.#ok({ items });
  }

  // ------------------------------------------------------------------ conversations

  /** @param {Query} query */
  async #conversations(query) {
    const [page, perPage] = paging(query);
    let filter = str(query.filter ?? 'all');
    filter = filter === '' ? 'all' : filter;
    if (!['all', 'unanswered', 'down'].includes(filter)) {
      return this.#invalid({ filter: 'Choose all, unanswered or down.' });
    }
    const list = await this.#yuzu.store().conversations((page - 1) * perPage, perPage, q(query), filter);
    return AdminApi.#ok({
      items: list.items.map(conversationRow),
      total: phpInt(list.total),
      page,
      per_page: perPage,
    });
  }

  /** @param {number} id */
  async #conversation(id) {
    const store = this.#yuzu.store();
    const row = await store.conversationById(id);
    if (row === null) {
      return this.#error(404, 'not_found');
    }
    const messages = [];
    for (const m of await store.conversationMessages(id)) {
      const links = m.links_json !== null && m.links_json !== undefined ? phpJsonDecode(phpString(m.links_json)) : [];
      messages.push({
        id: phpInt(m.id),
        role: phpString(m.role),
        content: phpString(m.content),
        created_at: phpString(m.created_at),
        page: strOrNull(m.page),
        provider: strOrNull(m.provider),
        model: strOrNull(m.model),
        links: links !== null && typeof links === 'object' ? Object.values(/** @type {object} */ (links)) : [],
        no_info: phpBool(m.no_info),
        feedback: m.feedback !== null && m.feedback !== undefined ? (phpInt(m.feedback) > 0 ? 1 : -1) : null,
      });
    }
    const conversation = {
      ...conversationRow(row),
      consent_at: row.consent_at !== null && row.consent_at !== undefined ? phpString(row.consent_at) : null,
      leads: await this.#yuzu.leads().idsForConversation(id),
    };
    return AdminApi.#ok({ conversation, messages });
  }

  /** @param {number} id */
  async #deleteConversation(id) {
    return (await this.#yuzu.store().deleteConversation(id)) ? AdminApi.#ok() : this.#error(404, 'not_found');
  }

  /** @param {Query} query */
  async #unanswered(query) {
    const days = intParam(query, 'days', 30, 1, 365);
    const items = [];
    for (const r of await this.#yuzu.store().unanswered(utcStamp(this.#nowSec() - days * 86400), 200)) {
      items.push({
        question: r.question !== null && r.question !== undefined ? phpString(r.question) : '',
        answer: phpString(r.answer),
        created_at: phpString(r.created_at),
        conversation_id: phpInt(r.conversation_id),
        page: strOrNull(r.page),
        reason: phpInt(r.no_info) === 1 ? 'no_info' : 'down',
      });
    }
    return AdminApi.#ok({ items });
  }

  // ------------------------------------------------------------------ usage

  /** @param {Query} query */
  async #usage(query) {
    const days = intParam(query, 'days', 30, 1, 180);
    const startStamp = utcStamp(this.#nowSec() - (days - 1) * 86400).slice(0, 10) + ' 00:00:00';
    const start = /** @type {number} */ (parseUtcStamp(startStamp));
    const since = utcStamp(start);
    const store = this.#yuzu.store();

    /** @type {Map<string, { calls: number, ok: number, tokens: number, cost_micros: number }>} */
    const byDay = new Map();
    for (const d of await store.usageByDay(since)) {
      byDay.set(d.date, d);
    }
    const list = [];
    for (let i = 0; i < days; i++) {
      const date = utcStamp(start + i * 86400).slice(0, 10);
      const d = byDay.get(date) ?? { calls: 0, ok: 0, tokens: 0, cost_micros: 0 };
      list.push({ date, calls: d.calls, ok: d.ok, failed: d.calls - d.ok, tokens: d.tokens, cost_usd: usdOf(phpInt(d.cost_micros)) });
    }

    const providers = [];
    /** @type {Record<string, number>} */
    const totals = { calls: 0, ok: 0, failed: 0, tokens: 0 };
    let cost = 0;
    for (const p of await store.usageByProvider(since)) {
      providers.push({
        provider: p.provider,
        model: p.model,
        billing: p.billing,
        calls: p.calls,
        ok: p.ok,
        failed: p.calls - p.ok,
        tokens: p.tokens,
        avg_latency_ms: p.avg_latency_ms,
        fallback_rate: p.calls > 0 ? phpRound(p.fallbacks / p.calls, 4) : 0,
        cost_usd: usdOf(p.cost_micros),
        estimated: p.estimated,
      });
      totals.calls += p.calls;
      totals.ok += p.ok;
      totals.failed += p.calls - p.ok;
      totals.tokens += p.tokens;
      cost += p.cost_micros;
    }
    totals.conversations = await store.conversationsSince(since);
    totals.cost_usd = usdOf(cost);

    const conv = await store.conversationCosts(since, 10);
    const top = [];
    for (const t of conv.top) {
      top.push({
        id: t.id,
        started_at: t.started_at,
        // Visitor text: the panel shows it as plain text
        first_question: t.first_question !== null && mbStrlen(t.first_question) > 200 ? mbSubstr(t.first_question, 0, 199) + '…' : t.first_question,
        calls: t.calls,
        cost_usd: usdOf(t.cost_micros),
      });
    }
    const chatCost = phpInt(conv.cost_micros);
    const status = await this.#budgetStatus();
    const byModel = [];
    for (const r of await store.monthCosts(phpString(status.month))) {
      byModel.push({
        provider: r.provider, model: r.model, calls: r.calls,
        input_tokens: r.input_tokens, output_tokens: r.output_tokens,
        cost_usd: usdOf(r.cost_micros), estimated_calls: r.estimated_calls,
      });
    }

    return AdminApi.#ok({
      currency: 'USD',
      aed_rate: AdminApi.AED_RATE,
      mode: this.#yuzu.aiMode(),
      days: list,
      providers,
      totals,
      cost: usdOf(cost),
      conversations_cost: {
        conversations: conv.conversations,
        chat_cost_usd: usdOf(chatCost),
        avg_cost_usd: conv.conversations > 0 ? usdOf(phpInt(phpRound(chatCost / conv.conversations))) : 0,
        top,
      },
      month: {
        month: status.month,
        spent_usd: status.spent_usd,
        budget_usd: status.budget_usd,
        by_model: byModel,
      },
    });
  }

  // ------------------------------------------------------------------ leads

  /** @param {Query} query */
  async #leads(query) {
    const [page, perPage] = paging(query);
    const status = leadStatusFilter(query);
    if (status === null) {
      return this.#invalid({ status: 'Choose all, new, contacted or closed.' });
    }
    const list = await this.#yuzu.leads().list((page - 1) * perPage, perPage, q(query), status);
    return AdminApi.#ok({
      items: list.items.map((l) => leadItem(/** @type {any} */ (l))),
      total: phpInt(list.total),
      page,
      per_page: perPage,
    });
  }

  /** @param {number} id */
  async #lead(id) {
    const lead = await this.#yuzu.leads().get(id);
    if (lead === null) {
      return this.#error(404, 'not_found');
    }
    /** @type {Record<string, unknown>|null} */
    let conversation = null;
    if (lead.conversation_id !== null) {
      const row = await this.#yuzu.store().conversationById(phpInt(lead.conversation_id));
      conversation = row !== null ? conversationRow(row) : null;
    }
    return AdminApi.#ok({ lead: leadDetail(/** @type {any} */ (lead)), conversation });
  }

  /** @param {Body} body @param {number} id */
  async #updateLead(body, id) {
    const leads = this.#yuzu.leads();
    if ((await leads.get(id)) === null) {
      return this.#error(404, 'not_found');
    }
    /** @type {Record<string, unknown>} */
    const changes = {};
    /** @type {Record<string, string>} */
    const errors = Object.create(null);
    if (Object.hasOwn(body, 'status')) {
      if (typeof body.status === 'string' && LeadStore.STATUSES.includes(body.status)) {
        changes.status = body.status;
      } else {
        errors.status = 'Choose new, contacted or closed.';
      }
    }
    if (Object.hasOwn(body, 'note')) {
      const note = body.note === null ? '' : (typeof body.note === 'string' ? phpTrim(Text.clean(body.note)) : null);
      if (note === null || mbStrlen(note) > 1000) {
        errors.note = 'Use at most 1000 characters.';
      } else {
        changes.note = note !== '' ? note : null;
      }
    }
    for (const key of Object.keys(body)) {
      if (key !== 'status' && key !== 'note') {
        errors[key] = 'Unknown field.';
      }
    }
    if (Object.keys(errors).length > 0) {
      return this.#invalid(errors);
    }
    await leads.update(id, /** @type {any} */ (changes));
    return AdminApi.#ok({ lead: leadDetail(/** @type {any} */ (await leads.get(id))) });
  }

  /** @param {number} id */
  async #deleteLead(id) {
    return (await this.#yuzu.leads().delete(id)) ? AdminApi.#ok() : this.#error(404, 'not_found');
  }

  /**
   * CSV of the leads, UTF-8 with BOM (opens correctly in Excel), safe against formula injection.
   * @param {Query} query
   */
  async #exportLeads(query) {
    const status = leadStatusFilter(query);
    if (status === null) {
      return this.#invalid({ status: 'Choose all, new, contacted or closed.' });
    }
    const form = this.#yuzu.leadForm();
    const labels = form.packLabels();
    const leads = await this.#yuzu.leads().export(status);
    /** @type {string[]} */
    const extra = [];
    for (const l of leads) {
      for (const k of Object.keys(/** @type {object} */ (l.fields ?? {}))) {
        if (!Object.hasOwn(labels, k) && !extra.includes(k)) {
          extra.push(k);
        }
      }
    }
    extra.sort(phpKsortCompare);
    /** @type {[string, string][]} */
    const columns = [...Object.entries(labels), ...extra.filter((k) => !Object.hasOwn(labels, k)).map((k) => /** @type {[string, string]} */ ([k, k]))];

    const head = ['ID', 'Received (UTC)', 'Status', 'Name', 'Phone', 'Email', ...columns.map(([, label]) => label), 'Message', 'Page', 'Language', 'Ref', 'Note', 'Consent (UTC)'];
    let csv = csvLine(head.map(AdminApi.csvCell));
    for (const l of leads) {
      /** @type {unknown[]} */
      const row = [String(l.id), l.created_at, l.status, l.name, l.phone, l.email];
      const fields = /** @type {Record<string, unknown>} */ (l.fields ?? {});
      for (const [k] of columns) {
        const v = Object.hasOwn(fields, k) ? fields[k] : '';
        row.push(typeof v === 'string' ? form.valueLabel(k, v) : '');
      }
      row.push(l.message, l.page, l.lang, l.ref, l.note, l.consent_at);
      csv += csvLine(row.map(AdminApi.csvCell));
    }
    return new YuzuResponse(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="yuzu-leads-' + utcStamp(this.#nowSec()).slice(0, 10) + '.csv"',
    }, '\uFEFF' + csv);
  }

  /** Email/webhook test: each only "sent", "off" or "failed" (no reasons: not a network probe). */
  async #testNotify() {
    const result = await this.#yuzu.notifier().test();
    return AdminApi.#ok({ ...result, webhook_key: await this.#yuzu.webhookKey().get() });
  }

  /** New random webhook signing key; the old one stops working at once. */
  async #regenerateWebhookKey() {
    return AdminApi.#ok({ webhook_key: await this.#yuzu.webhookKey().regenerate() });
  }

  async #packs() {
    const items = [];
    for (const p of this.#yuzu.packs().all().values()) {
      const pack = /** @type {Record<string, unknown>} */ (p);
      items.push({ id: pack.id, label: pack.label, topics: pack.topics, starters: pack.starters, lead_fields: pack.lead_fields });
    }
    return AdminApi.#ok({ items });
  }

  // ------------------------------------------------------------------ privacy

  /**
   * Leads and conversations of one person, found by phone, email and/or chat reference. Leads
   * match exactly (blind index); their conversations and the ref's are the person's own. Other
   * chats that only mention the phone or email are returned apart ("mentions"), for the admin to
   * review: they may be someone else's chat.
   * @param {Body} body
   * @returns {Promise<{ leads: Record<string, any>[], ids: number[], errors: Record<string, string>, mentions: number[] }>}
   */
  async #privacyMatch(body) {
    /** @type {Record<string, string>} */
    const errors = {};
    const phone = phpTrim(str(body.phone ?? ''));
    const email = phpTrim(str(body.email ?? ''));
    const ref = phpTrim(str(body.ref ?? ''));
    const e164 = phone !== '' ? Phone.normalise(phone) : null;
    if (phone !== '' && e164 === null) {
      errors.phone = 'Enter a phone number like +971 50 123 4567.';
    }
    if (email !== '' && (mbStrlen(email) > 190 || phpValidateEmail(email) === null)) {
      errors.email = 'Enter a valid email address.';
    }
    const refNorm = ref !== '' ? Store.normaliseRef(ref) : null;
    if (ref !== '' && refNorm === null) {
      errors.ref = 'A reference looks like YZ-4K7Q.';
    }
    if (phone === '' && email === '' && ref === '') {
      errors.phone = 'Enter a phone number, an email address or a chat reference.';
    }
    if (Object.keys(errors).length > 0) {
      return { leads: [], ids: [], errors, mentions: [] };
    }

    const store = this.#yuzu.store();
    const leadStore = this.#yuzu.leads();
    /** @type {Map<number, Record<string, any>>} */
    const leads = new Map();
    /** @type {Set<number>} */
    const conversations = new Set();
    /** @type {Set<number>} */
    const mentions = new Set();
    if (e164 !== null) {
      for (const l of await leadStore.findByPhone(e164)) {
        leads.set(phpInt(l.id), l);
      }
      for (const cid of await store.conversationIdsMentioningPhone(e164)) {
        mentions.add(phpInt(cid));
      }
    }
    if (email !== '') {
      for (const l of await leadStore.findByEmail(email)) {
        leads.set(phpInt(l.id), l);
      }
      for (const cid of await store.conversationIdsMentioningEmail(email)) {
        mentions.add(phpInt(cid));
      }
    }
    if (refNorm !== null) {
      const row = await store.conversationByRef(refNorm);
      if (row !== null) {
        conversations.add(phpInt(row.id));
        for (const l of await leadStore.findByConversation(phpInt(row.id))) {
          leads.set(phpInt(l.id), l);
        }
      }
    }
    for (const l of leads.values()) {
      if (l.conversation_id !== null) {
        conversations.add(phpInt(l.conversation_id));
      }
    }
    const desc = (/** @type {number} */ a, /** @type {number} */ b) => b - a;
    const sortedLeads = [...leads.entries()].sort((a, b) => desc(a[0], b[0])).map(([, l]) => l);
    const ids = [...conversations].sort(desc);
    const mentionIds = [...mentions].filter((id) => !conversations.has(id)).sort(desc);
    return { leads: sortedLeads, ids, errors: {}, mentions: mentionIds };
  }

  /**
   * Admin rows of these conversations (gone ones skipped).
   * @param {number[]} ids
   */
  async #privacyRows(ids) {
    const rows = [];
    for (const id of ids) {
      const row = await this.#yuzu.store().conversationById(id);
      if (row !== null) {
        rows.push(conversationRow(row));
      }
    }
    return rows;
  }

  /** @param {Body} body */
  async #privacyFind(body) {
    const m = await this.#privacyMatch(body);
    if (Object.keys(m.errors).length > 0) {
      return this.#invalid(m.errors);
    }
    return AdminApi.#ok({
      leads: m.leads.map(leadDetail),
      conversations: await this.#privacyRows(m.ids),
      mentions: await this.#privacyRows(m.mentions),
    });
  }

  /**
   * The person's own data, as a JSON file (their copy): leads and linked conversations only. Chats
   * that merely mention them may belong to someone else, so they are never exported.
   * @param {Body} body
   */
  async #privacyExport(body) {
    const m = await this.#privacyMatch(body);
    if (Object.keys(m.errors).length > 0) {
      return this.#invalid(m.errors);
    }
    const store = this.#yuzu.store();
    const conversations = [];
    for (const id of m.ids) {
      const row = await store.conversationById(id);
      if (row === null) {
        continue;
      }
      const messages = [];
      for (const msg of await store.conversationMessages(id)) {
        messages.push({ role: phpString(msg.role), content: phpString(msg.content), created_at: phpString(msg.created_at), page: msg.page ?? null });
      }
      conversations.push({ ...conversationRow(row), consent_at: row.consent_at ?? null, messages });
    }
    const json = prettyJson({
      exported_at: utcStamp(this.#nowSec()),
      site: phpString(this.#yuzu.settings().get('site.name', '')),
      leads: m.leads.map(leadDetail),
      conversations,
    });
    return new YuzuResponse(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="yuzu-privacy-export-' + utcStamp(this.#nowSec()).slice(0, 10) + '.json"',
    }, json);
  }

  /**
   * Deletes the leads and linked conversations. Chats that only mention the person are listed in
   * "mentions", not deleted.
   * @param {Body} body
   */
  async #privacyErase(body) {
    if (body.confirm !== true) {
      return this.#invalid({ confirm: 'Confirm that everything found should be deleted.' });
    }
    const m = await this.#privacyMatch(body);
    if (Object.keys(m.errors).length > 0) {
      return this.#invalid(m.errors);
    }
    const leadStore = this.#yuzu.leads();
    let deletedLeads = 0;
    for (const l of m.leads) {
      deletedLeads += (await leadStore.delete(phpInt(l.id))) ? 1 : 0;
    }
    let deletedConversations = 0;
    for (const id of m.ids) {
      await leadStore.deleteForConversation(id);
      deletedConversations += (await this.#yuzu.store().deleteConversation(id)) ? 1 : 0;
    }
    return AdminApi.#ok({ leads: deletedLeads, conversations: deletedConversations, mentions: await this.#privacyRows(m.mentions) });
  }

  /** A ready paragraph for the site's privacy policy, in English and Arabic. */
  async #policyText() {
    const s = this.#yuzu.settings();
    let site = trimStr(s.get('site.name', ''));
    site = site !== '' && site !== 'this website' ? site : 'our website';
    const siteAr = site !== 'our website' ? site : 'موقعنا';
    const chatDays = s.int('retention.chat_days', 30);
    const leadDays = s.int('retention.lead_days', 365);
    // Providers that can be tried in the current mode, with keys set (paid ones only in a paid mode)
    const catalog = this.#yuzu.catalog();
    const labels = await this.#yuzu.enabledProviderLabels();
    const gemini = phpString(catalog.provider('gemini')?.label ?? 'Google Gemini');
    const geminiFree = s.get('ai.plans.gemini') !== 'paid';
    /** @type {string[]} */
    const providers = [];
    /** @type {string[]} */
    const providersAr = [];
    for (const label of labels) {
      if (label === gemini && geminiFree) {
        providers.push(label + ' (only for visitors outside the EEA, the UK and Switzerland)');
        providersAr.push(label + ' (فقط للزوار من خارج المنطقة الاقتصادية الأوروبية والمملكة المتحدة وسويسرا)');
      } else {
        providers.push(label);
        providersAr.push(label);
      }
    }
    const list = providers.length > 0 ? providers.join(', ') : 'an AI service';
    const listAr = providersAr.length > 0 ? providersAr.join('، ') : 'خدمة ذكاء اصطناعي';
    // Every AI service Yuzu can use runs outside the UAE: say so whenever any provider is listed
    const outside = providers.length > 0;
    const contactUrl = trimStr(s.get('assistant.contact_url', ''));
    const contact = phpBool(contactUrl) ? contactUrl : trimStr(s.get('assistant.whatsapp', ''));
    const leads = s.bool('leads.enabled', true);

    const en = 'When you use the chat assistant on ' + site + ', we store your messages, the page you were on and your language for ' + chatDays + ' days, to answer you and to improve our answers. '
      + 'Your IP address is not stored; we keep only a one-way code of it to prevent abuse. '
      + 'To write the answers, your messages are sent to these AI services: ' + list + '. '
      + (outside ? 'Some of these services process data outside the UAE (for example in the United States or China). ' : '')
      + "Please don't share sensitive personal data in the chat. "
      + (leads ? 'If you ask us to contact you, we also store your name, mobile number and the details you enter (email and message if given), encrypted, for ' + leadDays + ' days, and use them only to answer your request. ' : '')
      + 'You can delete your chat at any time with "Delete my chat" in the chat menu. '
      + 'To ask for a copy of your data or for it to be deleted, contact us' + (contact !== '' ? ' (' + contact + ')' : '') + ' and give your phone number, email or the chat reference (Ref) if you have one.';
    const ar = 'عند استخدامك للمساعد الذكي على ' + siteAr + ' نحتفظ برسائلك والصفحة التي كنت عليها ولغتك لمدة ' + chatDays + ' يوماً للرد عليك وتحسين إجاباتنا. '
      + 'لا نحتفظ بعنوان IP الخاص بك، بل برمز مشفّر أحادي الاتجاه فقط لمنع إساءة الاستخدام. '
      + 'لكتابة الإجابات تُرسل رسائلك إلى خدمات الذكاء الاصطناعي التالية: ' + listAr + '. '
      + (outside ? 'تعالج بعض هذه الخدمات البيانات خارج دولة الإمارات (مثلاً في الولايات المتحدة أو الصين). ' : '')
      + 'يرجى عدم مشاركة بيانات شخصية حساسة في المحادثة. '
      + (leads ? 'إذا طلبت أن نتواصل معك فإننا نحتفظ أيضاً باسمك ورقم جوالك والتفاصيل التي تدخلها (البريد الإلكتروني والرسالة إن وُجدا) بشكل مشفّر لمدة ' + leadDays + ' يوماً، ونستخدمها فقط للرد على طلبك. ' : '')
      + 'يمكنك حذف محادثتك في أي وقت عبر «حذف محادثتي» في قائمة المحادثة. '
      + 'لطلب نسخة من بياناتك أو حذفها تواصل معنا' + (contact !== '' ? ' (' + contact + ')' : '') + ' مع ذكر رقم جوالك أو بريدك الإلكتروني أو رقم مرجع المحادثة (Ref) إن وُجد.';
    return AdminApi.#ok({ en, ar });
  }

  // ------------------------------------------------------------------ helpers

  #nowSec() {
    return Math.floor(this.#yuzu.runtime().now() / 1000);
  }

  /**
   * @param {'error'|'warn'|'info'} level
   * @param {string} message
   */
  #log(level, message) {
    try {
      this.#yuzu.runtime().log(level, message);
    } catch {
      // logging must never break an answer
    }
  }
}

/** Named export of AdminApi.csvCell (the leads.json csv_cell fixtures use either). */
export const csvCell = AdminApi.csvCell;

// ------------------------------------------------------------------ module helpers

/**
 * PHP's is_string($v) ? $v : ''.
 * @param {unknown} v
 * @returns {string}
 */
function str(v) {
  return typeof v === 'string' ? v : '';
}

/**
 * trim((string) $v).
 * @param {unknown} v
 */
function trimStr(v) {
  return phpTrim(phpString(v));
}

/**
 * @param {string|null} v
 * @returns {string|null}
 */
function nonEmpty(v) {
  return v !== null && v !== '' ? v : null;
}

/** @param {unknown} v */
function strOrNull(v) {
  return v !== null && v !== undefined ? phpString(v) : null;
}

/**
 * strtolower without trimming (ASCII only, as PHP 8).
 * @param {string} s
 */
function asciiLowerTrimless(s) {
  return s.replace(/[A-Z]+/g, (c) => c.toLowerCase());
}

/**
 * (array) $x read as a record (lists become index-keyed records; scalars none).
 * @param {unknown} x
 * @returns {Record<string, any>}
 */
function asRecord(x) {
  if (x instanceof Map) {
    return Object.fromEntries(x);
  }
  if (Array.isArray(x)) {
    return { ...x };
  }
  return isPlainObject(x) ? /** @type {Record<string, any>} */ (x) : {};
}

/** @param {unknown} x */
function isPhpArray(x) {
  return Array.isArray(x) || isPlainObject(x) || x instanceof Map;
}

/**
 * (array) $x as a list of its values.
 * @param {unknown} x
 * @returns {unknown[]}
 */
function phpList(x) {
  if (x === null || x === undefined) {
    return [];
  }
  if (Array.isArray(x)) {
    return x;
  }
  if (isPlainObject(x)) {
    return Object.values(/** @type {object} */ (x));
  }
  return [x];
}

/** PHP empty() for an array-ish value. @param {unknown} x */
function isEmptyValue(x) {
  if (x === undefined || x === null || x === false || x === '' || x === 0 || x === '0') {
    return true;
  }
  if (Array.isArray(x)) {
    return x.length === 0;
  }
  return isPlainObject(x) && Object.keys(/** @type {object} */ (x)).length === 0;
}

/**
 * A top-level JSON list as PHP's array: index keys.
 * @param {unknown[]} list
 * @returns {Body}
 */
function listBody(list) {
  /** @type {Body} */
  const out = Object.create(null);
  list.forEach((v, i) => {
    out[String(i)] = v;
  });
  return out;
}

/**
 * htmlspecialchars($s, ENT_QUOTES | ENT_HTML5) (html5: ' → &apos;) or ENT_QUOTES (' → &#039;).
 * @param {string} s
 * @param {boolean} html5
 */
function htmlSpecialChars(s, html5) {
  return s.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return html5 ? '&apos;' : '&#039;';
    }
  });
}

/** @param {string} reason */
function guardMessage(reason) {
  switch (reason) {
    case 'blocked':
      return 'That address is on a private network. Allow it in the site configuration (ai.custom.allow_private) to use a server on your own network.';
    case 'unresolved':
      return "That address can't be reached from this server.";
    case 'credentials in url':
    case 'query or fragment':
      return 'Use the plain base address, without a user name, password, ? or # part.';
    default:
      return 'Use an https:// address';
  }
}

/**
 * @param {string} status
 * @param {string} label
 */
function listMessage(status, label) {
  switch (status) {
    case 'auth': return 'Bad key: ' + label + ' refused it. Check that you copied the whole key.';
    case 'rate_limited': return 'Rate limited, try in a minute.';
    case 'timeout': return 'Timeout: ' + label + " didn't answer in time. Try again.";
    case 'network': return "Couldn't reach " + label + ". Check the server's internet connection.";
    case 'server_error': return label + ' had a server error. Try again later.';
    case 'billing': return label + " says the account can't pay (out of credit or billing off).";
    case 'not_found': return label + "'s model list wasn't found at this address. Check the address.";
    case 'endpoint': return 'The ' + label + " address isn't allowed. Check it on this card.";
    case 'malformed': return label + " answered, but Yuzu couldn't read the model list.";
    case 'no_key': return 'No ' + label + ' key is saved yet.';
    default: return label + ' answered with an error.';
  }
}

/**
 * @param {Result} r
 * @param {boolean} ok
 * @param {string} label
 */
function testMessage(r, ok, label) {
  if (ok) {
    const seconds = phpNumberFormat(r.latencyMs / 1000, 1, '.', '');
    return r.ok ? label + ' answered in ' + seconds + ' s.' : label + ' accepted the key (in ' + seconds + ' s) but sent an empty reply.';
  }
  switch (r.status) {
    case 'auth': return 'Bad key: ' + label + ' refused it. Check that you copied the whole key.';
    case 'rate_limited': return 'Rate limited, try in a minute.';
    case 'not_found': return 'Model not found: ' + label + " doesn't offer " + r.model + ' to this key.';
    case 'timeout': return 'Timeout: ' + label + " didn't answer in time. Try again.";
    case 'network': return "Couldn't reach " + label + ". Check the server's internet connection.";
    case 'server_error': return label + ' had a server error. Try again later.';
    case 'refused': return label + ' refused the test message.';
    case 'billing': return label + " says the account can't pay (out of credit or billing off).";
    default:
      return r.httpStatus === 402
        ? 'Model not free: ' + label + ' wants payment for ' + r.model + '.'
        : label + ' answered with an error' + (r.httpStatus !== null ? ' (HTTP ' + r.httpStatus + ')' : '') + '.';
  }
}

/** @param {string} status */
function listReason(status) {
  switch (status) {
    case 'auth': return 'bad key';
    case 'no_key': return 'no key saved';
    case 'timeout': return 'timeout';
    case 'network': return 'network error';
    case 'rate_limited': return 'rate limited';
    case 'billing': return 'billing problem';
    case 'endpoint': return 'address not allowed';
    case 'not_found': return 'not found';
    case 'server_error': return 'provider error';
    case 'malformed': return 'unreadable answer';
    default: return 'error';
  }
}

/**
 * @param {Price|null} p
 * @returns {{ input: number, output: number, source: string, checked: string|null }|null}
 */
function priceArray(p) {
  return p === null ? null : { input: p.input, output: p.output, source: p.source, checked: p.checked };
}

/**
 * USD for one typical answer (3,500 input and 500 output tokens), or null without a price.
 * @param {Price|null} p
 * @returns {number|null}
 */
function estAnswer(p) {
  return p === null ? null : usdOf(p.micros(AdminApi.ANSWER_INPUT_TOKENS, AdminApi.ANSWER_OUTPUT_TOKENS));
}

/** @param {number} micros */
function usdOf(micros) {
  return phpRound(micros / 1_000_000, 6);
}

/**
 * UTC stamp → "Y-m-d H:i <zone>" in the zone, or null when PHP's DateTimeZone would refuse it.
 * PHP accepts zone names case-insensitively and reports the canonical name.
 * @param {string} utc
 * @param {string} zone
 * @param {Set<string>|null} zones
 * @returns {string|null}
 */
export function localTime(utc, zone, zones) {
  const sec = parseUtcStamp(utc);
  if (sec === null) {
    return null;
  }
  /** @type {string|null} */
  let name = null;
  if (zone.toUpperCase() === 'UTC') {
    name = 'UTC';
  } else if (zones !== null) {
    if (zones.has(zone)) {
      name = zone;
    } else {
      const lower = zone.toLowerCase();
      for (const z of zones) {
        if (z.toLowerCase() === lower) {
          name = z;
          break;
        }
      }
    }
  } else {
    name = zone;
  }
  if (name === null) {
    return null;
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: name, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(new Date(sec * 1000));
    /** @type {Record<string, string>} */
    const p = {};
    for (const part of parts) {
      p[part.type] = part.value;
    }
    return p.year.padStart(4, '0') + '-' + p.month + '-' + p.day + ' ' + p.hour + ':' + p.minute + ' ' + name;
  } catch {
    return null;
  }
}

/**
 * @param {Query} query
 * @returns {[number, number]}
 */
function paging(query) {
  return [intParam(query, 'page', 1, 1, 100000), intParam(query, 'per_page', 25, 1, MAX_PER_PAGE)];
}

/**
 * @param {Query} query
 * @param {string} name
 * @param {number} def
 * @param {number} min
 * @param {number} max
 */
function intParam(query, name, def, min, max) {
  const v = query[name] ?? null;
  if (Number.isInteger(v) || (typeof v === 'string' && /^[0-9]{1,9}\n?$/.test(v))) {
    return Math.max(min, Math.min(max, phpInt(v)));
  }
  return def;
}

/** @param {Query} query */
function q(query) {
  const v = query.q;
  const s = typeof v === 'string' ? phpTrim(Text.clean(v)) : '';
  return mbSubstr(s, 0, 200);
}

/**
 * @param {Body} input
 * @param {boolean} partial
 * @returns {[Record<string, unknown>, Record<string, string>]}
 */
function validateFact(input, partial) {
  /** @type {Record<string, unknown>} */
  const out = {};
  /** @type {Record<string, string>} */
  const errors = {};
  for (const [field, max] of /** @type {[string, number][]} */ ([['topic', 190], ['fact', 2000]])) {
    if (!Object.hasOwn(input, field)) {
      if (!partial) {
        errors[field] = 'Enter 1 to ' + max + ' characters.';
      }
      continue;
    }
    let value = typeof input[field] === 'string' ? Text.clean(input[field]) : '';
    if (field === 'topic') {
      value = phpTrim(value.replace(U_SPACES, ' '));
    }
    if (value === '' || mbStrlen(value) > max) {
      errors[field] = 'Enter 1 to ' + max + ' characters.';
    } else {
      out[field] = value;
    }
  }
  if (Object.hasOwn(input, 'lang')) {
    if (input.lang === 'en' || input.lang === 'ar') {
      out.lang = input.lang;
    } else {
      errors.lang = 'Choose en or ar.';
    }
  }
  if (Object.hasOwn(input, 'url')) {
    const url = input.url === null ? '' : (typeof input.url === 'string' ? phpTrim(input.url) : null);
    if (url === '') {
      out.url = null;
    } else if (url === null || mbStrlen(url) > 500 || !/^https?:\/\/[^\t\n\v\f\r <>"'\\]+\n?$/i.test(url) || url.endsWith('\n') || Text.origin(url) === null) {
      errors.url = 'Enter a full address, like https://example.com/page, or leave it empty.';
    } else {
      out.url = url;
    }
  }
  for (const field of ['always', 'active']) {
    if (Object.hasOwn(input, field)) {
      if (typeof input[field] === 'boolean') {
        out[field] = input[field];
      } else {
        errors[field] = 'Choose on or off.';
      }
    }
  }
  return [out, errors];
}

/**
 * The defaults PHP's `$values += [...]` adds (keys not in values).
 * @param {Record<string, unknown>} full
 * @param {Record<string, unknown>} values
 */
function pickMissing(full, values) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(full)) {
    if (!Object.hasOwn(values, k)) {
      out[k] = v;
    }
  }
  return out;
}

/** @param {Record<string, unknown>} row */
function factRow(row) {
  return {
    id: phpInt(row.id),
    topic: phpString(row.topic),
    fact: phpString(row.fact),
    lang: phpString(row.lang),
    url: row.url !== null && row.url !== undefined && row.url !== '' ? phpString(row.url) : null,
    always: phpBool(row.always_include),
    active: phpBool(row.active),
    updated_at: phpString(row.updated_at),
  };
}

/**
 * @param {Record<string, unknown>} r
 * @returns {Record<string, unknown>}
 */
function conversationRow(r) {
  const first = r.first_question !== null && r.first_question !== undefined ? phpString(r.first_question) : null;
  return {
    id: phpInt(r.id),
    started_at: phpString(r.created_at),
    last_message_at: phpString(r.last_message_at),
    lang: strOrNull(r.lang),
    start_page: strOrNull(r.start_page),
    message_count: phpInt(r.message_count),
    first_question: first !== null && mbStrlen(first) > 200 ? mbSubstr(first, 0, 199) + '…' : first,
    unanswered: phpInt(r.unanswered),
    down: phpInt(r.down),
    ref: strOrNull(r.ref),
  };
}

/** @param {Query} query */
function leadStatusFilter(query) {
  let status = str(query.status ?? 'all');
  status = status === '' ? 'all' : status;
  return status === 'all' || LeadStore.STATUSES.includes(status) ? status : null;
}

/**
 * (object) $fields: a list becomes an index-keyed object, [] becomes {}.
 * @param {unknown} x
 */
function toObject(x) {
  if (Array.isArray(x)) {
    return { ...x };
  }
  return isPlainObject(x) ? { .../** @type {object} */ (x) } : {};
}

/** @param {Record<string, any>} l */
function leadItem(l) {
  return {
    id: l.id,
    created_at: l.created_at,
    name: l.name,
    phone: l.phone,
    email: l.email,
    fields: toObject(l.fields),
    status: l.status,
    page: l.page,
    lang: l.lang,
    conversation_id: l.conversation_id,
    ref: l.ref,
    notified: l.notified,
  };
}

/** @param {Record<string, any>} l */
function leadDetail(l) {
  return { ...leadItem(l), message: l.message, note: l.note, consent_at: l.consent_at };
}

/**
 * ksort() of string keys: integer-like keys compare as numbers with each other, otherwise as
 * strings (PHP 8 comparison).
 * @param {string} a
 * @param {string} b
 */
function phpKsortCompare(a, b) {
  const na = /^(0|-?[1-9][0-9]*)$/.test(a);
  const nb = /^(0|-?[1-9][0-9]*)$/.test(b);
  if (na && nb) {
    return Number(a) - Number(b);
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * One line of fputcsv($out, $row, ',', '"', ''): a field is quoted when it contains the
 * delimiter, the enclosure, a newline, CR, tab or space; quotes are doubled; lines end with "\n".
 * @param {string[]} cells
 */
function csvLine(cells) {
  return cells.map((c) => (/[,"\n\r\t ]/.test(c) ? '"' + c.replaceAll('"', '""') + '"' : c)).join(',') + '\n';
}

/**
 * json_encode(..., JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE): four-space
 * indent; U+2028/U+2029 escaped as PHP does.
 * @param {unknown} data
 */
function prettyJson(data) {
  return JSON.stringify(data, null, 4).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

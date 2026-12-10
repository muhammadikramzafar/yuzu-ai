// @ts-check
/**
 * Port of Http\Api: the public API (spec/api.md, spec/week4.md): /chat, /feedback, /config,
 * /health, /widget.js, /lead, /handoff, /forget, /consent. Origin rules, CORS allow-list, no
 * cookies, `Cache-Control: no-store`, `X-Robots-Tag: noindex`, `nosniff` (spec 19 item 20).
 */

import { YuzuResponse } from './response.js';
import { Hours } from '../support/hours.js';
import { Text } from '../support/text.js';
import { parseUrl } from '../support/parse-url.js';
import { errorClass } from '../support/errors.js';
import { toHex, utf8 } from '../support/bytes.js';
import { asciiLower, phpArrayUnique, phpBool, phpRtrim, phpString, phpTrim } from '../support/php.js';
import { hoursConfig } from '../chat/prompt-builder.js';

/** @typedef {import('./request.js').YuzuRequest} YuzuRequest */
/** @typedef {import('../config/settings.js').Settings} Settings */
/** @typedef {import('../chat/chat-service.js').ChatService} ChatService */
/** @typedef {import('../ai/router.js').Router} Router */
/** @typedef {import('../leads/lead-service.js').LeadService} LeadService */
/** @typedef {import('../leads/lead-form.js').LeadForm} LeadForm */
/** @typedef {(level: 'error'|'warn'|'info', message: string) => void} Log */

/**
 * @typedef {object} ApiOptions
 * @property {string} version                                 GET /health and /config
 * @property {boolean} [dev]
 * @property {(() => Promise<Uint8Array|null>)|null} [widget]  the widget script's bytes (resources/widget/yuzu.js)
 * @property {LeadService|null} [leads]
 * @property {LeadForm|null} [form]
 * @property {Record<string, any>} [pack]
 * @property {((request: YuzuRequest) => Promise<string|null>|string|null)|null} [country]
 * @property {Log} [log]
 * @property {() => number} [now]                             epoch ms (hours in /config)
 * @property {Set<string>|null} [zones]                       valid time zones (resources/timezones.json)
 */

const DEV_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:[0-9]+)?$/;
const TWIN = /^(https?:\/\/)(www\.)?([^/]+)$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const HTTP_SCHEME = /^https?:\/\//i;

export class Api {
  /**
   * @param {Settings} settings
   * @param {ChatService} chat
   * @param {Router} router
   * @param {ApiOptions} options
   */
  constructor(settings, chat, router, options) {
    /** @private */ this.settings = settings;
    /** @private */ this.chat = chat;
    /** @private */ this.router = router;
    /** @private */ this.version = options.version;
    /** @private */ this.dev = options.dev ?? false;
    /** @private */ this.widgetBytes = options.widget ?? null;
    /** @private */ this.leads = options.leads ?? null;
    /** @private */ this.form = options.form ?? null;
    /** @private */ this.pack = options.pack ?? {};
    /** @private */ this.countryFn = options.country ?? null;
    /** @private */ this.log = options.log ?? (() => {});
    /** @private */ this.now = options.now ?? (() => Date.now());
    /** @private */ this.zones = options.zones ?? null;
  }

  /**
   * @param {YuzuRequest} request
   * @returns {Promise<YuzuResponse>}
   */
  async handle(request) {
    /** @type {YuzuResponse} */
    let response;
    try {
      response = await this.route(request);
    } catch (e) {
      // The class name only: messages can carry visitor or provider data
      this.log('error', 'public API error (' + errorClass(e) + ')');
      response = this.chat.error(500, 'server_error', 'en');
    }
    if ('/' + phpTrim(request.path, '/') === '/widget.js' && response.status < 400) {
      // Cacheable for 5 minutes, then revalidated with the ETag
      return response.withHeaders({ 'Cache-Control': 'public, max-age=300', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' });
    }
    return response.withHeaders({
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'X-Content-Type-Options': 'nosniff',
      ...this.cors(request),
    });
  }

  /**
   * @private
   * @param {YuzuRequest} request
   * @returns {Promise<YuzuResponse>}
   */
  async route(request) {
    const path = '/' + phpTrim(request.path, '/');
    /** @type {Record<string, string>} */
    const routes = { '/chat': 'POST', '/feedback': 'POST', '/config': 'GET', '/health': 'GET', '/widget.js': 'GET' };
    if (this.leads !== null) {
      Object.assign(routes, { '/lead': 'POST', '/handoff': 'POST', '/forget': 'POST', '/consent': 'POST' });
    }

    if (!Object.hasOwn(routes, path)) {
      return this.chat.error(404, 'not_found', 'en');
    }
    const allowed = routes[path];
    if (request.method === 'OPTIONS') {
      return this.originAllowed(request) ? YuzuResponse.noContent() : this.chat.error(403, 'forbidden_origin', 'en');
    }
    if (request.method !== allowed && !(request.method === 'HEAD' && allowed === 'GET')) {
      return this.chat.error(405, 'method_not_allowed', 'en').withHeader('Allow', allowed + ', OPTIONS');
    }

    if (path === '/widget.js') {
      return this.widget(request);
    }
    if (path === '/health') {
      return YuzuResponse.json(200, { ok: true, version: this.version, ready: this.router.ready(), providers: this.router.count() });
    }
    if (!this.originAllowed(request)) {
      return this.chat.error(403, 'forbidden_origin', 'en');
    }

    const input = () => {
      const data = request.json();
      // A top-level JSON list is read as PHP reads a list: field lookups find nothing
      return Array.isArray(data) ? {} : /** @type {Record<string, unknown>} */ (data);
    };
    const leads = /** @type {LeadService} */ (this.leads);
    switch (path) {
      case '/chat':
        return this.chat.chat(input(), request.ip, await this.country(request));
      case '/feedback':
        return this.chat.feedback(input());
      case '/config':
        return YuzuResponse.json(200, this.publicConfig());
      case '/lead':
        return leads.lead(input(), request.ip);
      case '/handoff':
        return leads.handoff(input(), request.ip, await this.country(request));
      case '/forget':
        return leads.forget(input(), request.ip);
      default:
        return leads.consent(input(), request.ip);
    }
  }

  /**
   * The visitor's country (for geo routing only); a failing resolver means unknown.
   * @private
   * @param {YuzuRequest} request
   * @returns {Promise<string|null>}
   */
  async country(request) {
    if (this.countryFn === null) {
      return null;
    }
    /** @type {unknown} */
    let country;
    try {
      country = await this.countryFn(request);
    } catch (e) {
      this.log('error', 'the country lookup failed (' + errorClass(e) + ')');
      return null;
    }
    return typeof country === 'string' ? country : null;
  }

  /**
   * Browser requests must come from the site itself (or an allowed origin).
   * @param {YuzuRequest} request
   * @returns {boolean}
   */
  originAllowed(request) {
    const header = request.header('origin');
    if (header === null || header === '') {
      // Browsers leave Origin out of same-origin GETs (e.g. the widget's /config on its own site);
      // Sec-Fetch-Site is set by the browser itself and can't be changed by page scripts.
      // GET /config is public (no secrets), so it is also fine without either header.
      const path = '/' + phpTrim(request.path, '/');
      return this.dev
        || asciiLower(request.header('sec-fetch-site') ?? '') === 'same-origin'
        || ((request.method === 'GET' || request.method === 'HEAD') && path === '/config');
    }
    const origin = Text.origin(header);
    if (origin === null) {
      return false;
    }
    if (this.dev && DEV_ORIGIN.test(origin)) {
      return true;
    }
    return this.allowedOrigins().includes(origin);
  }

  /**
   * @returns {string[]}
   */
  allowedOrigins() {
    /** @type {string[]} */
    const list = [];
    // The site's www / non-www twin is the same site (owners often save one and visitors use the other)
    const site = Text.origin(phpString(this.settings.get('site.url', '')));
    const m = site !== null ? TWIN.exec(site) : null;
    if (m !== null && m[3].split('.').length - 1 >= 1) {
      list.push(m[1] + ((m[2] ?? '') === '' ? 'www.' : '') + m[3]);
    }
    for (const url of [phpString(this.settings.get('site.url', '')), ...listOf(this.settings.get('allowed_origins', []))]) {
      const o = typeof url === 'string' ? Text.origin(url) : null;
      if (o !== null) {
        list.push(o);
      }
    }
    return phpArrayUnique(list);
  }

  /**
   * @private
   * @param {YuzuRequest} request
   * @returns {Record<string, string>}
   */
  cors(request) {
    const origin = request.header('origin');
    if (origin === null || !this.originAllowed(request)) {
      return { Vary: 'Origin' };
    }
    return {
      'Access-Control-Allow-Origin': phpString(Text.origin(origin)),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    };
  }

  /**
   * The chat widget script. Any page may load it; it only talks to this API.
   * @private
   * @param {YuzuRequest} request
   * @returns {Promise<YuzuResponse>}
   */
  async widget(request) {
    const js = this.widgetBytes !== null ? await this.widgetBytes() : null;
    if (js === null || js.length === 0) {
      return this.chat.error(404, 'not_found', 'en');
    }
    const etag = '"' + (await sha256Hex(js)).slice(0, 32) + '"';
    const headers = {
      'Content-Type': 'application/javascript; charset=utf-8',
      ETag: etag,
      'Access-Control-Allow-Origin': '*',
    };
    if (request.header('if-none-match') === etag) {
      return new YuzuResponse(304, headers);
    }
    return new YuzuResponse(200, headers, request.method === 'HEAD' ? '' : js);
  }

  /**
   * GET /config.
   * @returns {Record<string, unknown>}
   */
  publicConfig() {
    const a = objectOf(this.settings.get('assistant', {}));
    const formOn = this.form !== null && this.form.enabled();
    const theme = a.theme ?? 'auto';
    return {
      ok: true,
      version: this.version,
      ready: this.router.ready() && this.settings.bool('enabled', true),
      assistant: {
        name: phpString(a.name ?? 'Yuzu'),
        site_name: phpString(this.settings.get('site.name', '')),
        greeting: a.greeting ?? [],
        color: COLOR.test(phpString(a.color ?? '')) ? a.color : '#FACC15',
        position: (a.position ?? 'right') === 'left' ? 'left' : 'right',
        theme: theme === 'light' || theme === 'dark' ? theme : 'auto',
        branding: phpBool(a.branding ?? true),
        starters: this.starters(objectOf(a.starters)),
        contact: { whatsapp: phpString(a.whatsapp ?? ''), url: phpString(a.contact_url ?? '') },
      },
      limits: { max_input_chars: this.settings.int('limits.max_input_chars', 2000) },
      leads: {
        enabled: formOn,
        fields: formOn && this.form !== null ? this.form.fields() : [],
      },
      hours: new Hours(hoursConfig(this.settings.get('hours', {})), { now: this.now, zones: this.zones ?? undefined }).status(this.now()),
      privacy: {
        require_consent: this.settings.bool('privacy.require_consent', false),
        notice: {
          en: phpString(this.settings.get('privacy.notice.en', '')),
          ar: phpString(this.settings.get('privacy.notice.ar', '')),
        },
        policy_url: phpString(this.settings.get('privacy.policy_url', '')),
        chat_days: this.settings.int('retention.chat_days', 30),
      },
      pack: phpString(this.pack.id ?? 'general'),
      link_hosts: this.linkHosts(a),
    };
  }

  /**
   * Hosts the widget may turn into clickable links in a reply: the site (and its www twin), the
   * allowed origins, and the configured contact, WhatsApp and privacy links.
   * @private
   * @param {Record<string, unknown>} a the assistant settings
   * @returns {string[]}
   */
  linkHosts(a) {
    const urls = [
      ...this.allowedOrigins(),
      phpString(a.whatsapp ?? ''),
      phpString(a.contact_url ?? ''),
      phpString(this.settings.get('privacy.policy_url', '')),
    ];
    /** @type {string[]} */
    const hosts = [];
    for (const url of urls) {
      const parsed = parseUrl(phpTrim(url));
      const host = parsed !== null ? parsed.host : undefined;
      if (typeof host === 'string' && host !== '' && HTTP_SCHEME.test(phpTrim(url))) {
        hosts.push(phpRtrim(asciiLower(host), '.'));
      }
    }
    return phpArrayUnique(hosts);
  }

  /**
   * The owner's starters; the pack's for a language the owner left empty.
   * @private
   * @param {Record<string, unknown>} own
   * @returns {{ en: string[], ar: string[] }}
   */
  starters(own) {
    const packStarters = objectOf(this.pack.starters);
    /** @type {{ en: string[], ar: string[] }} */
    const out = { en: [], ar: [] };
    for (const lang of /** @type {const} */ (['en', 'ar'])) {
      const list = listOf(own[lang]).filter((s) => typeof s === 'string');
      out[lang] = /** @type {string[]} */ (list.length > 0 ? list : listOf(packStarters[lang]));
    }
    return out;
  }
}

/**
 * PHP's (array) cast as a list of values (array_values).
 * @param {unknown} x
 * @returns {unknown[]}
 */
function listOf(x) {
  if (x === null || x === undefined) {
    return [];
  }
  if (Array.isArray(x)) {
    return x;
  }
  if (typeof x === 'object') {
    return Object.values(x);
  }
  return [x];
}

/**
 * PHP's (array) cast read as an associative array.
 * @param {unknown} x
 * @returns {Record<string, any>}
 */
function objectOf(x) {
  if (x !== null && typeof x === 'object') {
    return Array.isArray(x) ? Object.fromEntries(x.map((v, i) => [String(i), v])) : /** @type {Record<string, any>} */ (x);
  }
  return x === null || x === undefined ? {} : { 0: x };
}

/**
 * @param {Uint8Array|string} data
 * @returns {Promise<string>}
 */
export async function sha256Hex(data) {
  const bytes = typeof data === 'string' ? utf8(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', /** @type {Uint8Array<ArrayBuffer>} */ (bytes));
  return toHex(new Uint8Array(digest));
}

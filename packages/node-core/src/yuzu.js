// @ts-check
/**
 * Port of Yuzu (the PHP entry point) as one request scope (spec 14.1). createYuzu() (app.js)
 * holds what never changes between requests (database, runtime, parsed catalog, packs, prompt,
 * Crypto) and builds a fresh Yuzu for every request: settings are read once per request, and
 * per-request caches (router(), budget()) never leak between requests.
 *
 * Methods that read the store or build the router are async; the rest mirror PHP one to one.
 */

import { Budget } from './ai/budget.js';
import { BudgetMailer } from './ai/budget-mailer.js';
import { ChainEntry } from './ai/chain-entry.js';
import { ChainPlanner } from './ai/chain-planner.js';
import { Geo } from './ai/geo.js';
import { Router } from './ai/router.js';
import { ChatService } from './chat/chat-service.js';
import { PromptBuilder, hoursConfig } from './chat/prompt-builder.js';
import { AdminApi } from './admin/admin-api.js';
import { PasswordAuth } from './admin/password-auth.js';
import { Settings } from './config/settings.js';
import { Crawler } from './crawl/crawler.js';
import { Api } from './http/api.js';
import { FactsSource } from './knowledge/facts-source.js';
import { Index } from './knowledge/index.js';
import { IndexSource } from './knowledge/index-source.js';
import { KnowledgeBase } from './knowledge/knowledge-base.js';
import { QueryTranslator } from './knowledge/query-translator.js';
import { Synonyms } from './knowledge/synonyms.js';
import { LeadForm } from './leads/lead-form.js';
import { LeadService } from './leads/lead-service.js';
import { LeadStore } from './leads/lead-store.js';
import { Notifier } from './leads/notifier.js';
import { WebhookKey } from './leads/webhook-key.js';
import { Packs } from './packs/packs.js';
import { EndpointGuard } from './providers/endpoint-guard.js';
import { MockProvider } from './providers/mock-provider.js';
import { ModelLister } from './providers/model-lister.js';
import { Schema } from './store/schema.js';
import { Hours } from './support/hours.js';
import { InvalidArgumentError, errorClass } from './support/errors.js';
import { isPlainObject, phpString, phpTrim } from './support/php.js';

/** @typedef {import('./runtime/runtime.js').Runtime} Runtime */
/** @typedef {import('./store/database.js').Database} Database */
/** @typedef {import('./store/store.js').Store} Store */
/** @typedef {import('./support/crypto.js').Crypto} Crypto */
/** @typedef {import('./providers/catalog.js').Catalog} Catalog */
/** @typedef {import('./providers/provider.js').Provider} Provider */
/** @typedef {import('./knowledge/source.js').Source} Source */
/** @typedef {import('./http/request.js').YuzuRequest} YuzuRequest */
/** @typedef {import('./admin/auth.js').Auth} Auth */
/** @typedef {(to: string, subject: string, body: string, headers: Record<string, string>) => Promise<boolean>|boolean} Mailer */

/** Yuzu::VERSION; equals packages/node-core/package.json "version" (a test checks it). */
export const VERSION = '0.3.1';

/**
 * Everything a scope shares with the app (built once by createYuzu()).
 * @typedef {object} Shared
 * @property {Runtime} runtime
 * @property {Database} db
 * @property {Store} store
 * @property {Crypto} crypto
 * @property {Catalog} catalog
 * @property {Packs} packs
 * @property {string|null} promptText
 * @property {Set<string>|null} zones
 * @property {boolean} dev
 * @property {Record<string, unknown>} config                 host config
 * @property {Record<string, Record<string, string>>} keys    host keys
 * @property {Source[]} sources
 * @property {(Provider|ChainEntry)[]|null} providers
 * @property {Mailer|null} mailer
 * @property {string|null} mailFrom
 * @property {((lead: Record<string, unknown>) => unknown)|null} onLead
 * @property {((request: YuzuRequest) => Promise<string|null>|string|null)|null} country
 * @property {((host: string) => string[]|Promise<string[]>)|null} webhookResolver
 * @property {((host: string) => string[]|Promise<string[]>)|null} crawlResolver
 * @property {string} publicPath
 * @property {string} adminPath
 * @property {{ auth?: Auth, crawler?: Record<string, unknown> }} admin
 */

export class Yuzu {
  static VERSION = VERSION;

  /**
   * Builds a request scope: reads the settings once.
   * @param {Shared} shared
   * @returns {Promise<Yuzu>}
   */
  static async create(shared) {
    const settings = await Settings.load(shared.store, shared.crypto, shared.config, shared.keys, shared.runtime.env);
    return new Yuzu(shared, settings);
  }

  /**
   * Internal: use Yuzu.create() (or app.scope()).
   * @param {Shared} shared
   * @param {Settings} settings
   */
  constructor(shared, settings) {
    /** @private */ this.shared = shared;
    /** @private */ this.settingsValue = settings;
    /** @private @type {Source[]} */ this.extraSources = [...shared.sources];
    /** @private @type {string[]} */ this.skipped = [];
    /** @private @type {Router|null} */ this.routerValue = null;
    /** @private @type {Budget|null} */ this.budgetValue = null;
    /** @private @type {EndpointGuard|null} */ this.guardValue = null;
    /** @private @type {ModelLister|null} */ this.listerValue = null;
    const synonyms = /** @type {unknown[]} */ (this.pack().synonyms ?? []);
    /** @private */
    this.indexValue = new Index(shared.db, synonyms.length > 0 ? new Synonyms(synonyms) : null, { now: shared.runtime.now });
  }

  /** The searchable site knowledge (crawled pages and pages a platform adds itself). */
  index() {
    return this.indexValue;
  }

  /**
   * The site crawler. Call start() once, then step() until it reports done.
   * @param {Record<string, unknown>} [options] see Crawler; site_url defaults to the site.url setting
   * @returns {Crawler}
   */
  crawler(options = {}) {
    const siteUrl = phpString(options.site_url ?? this.settingsValue.get('site.url', ''));
    if (siteUrl === '') {
      throw new InvalidArgumentError('Yuzu: set site.url before crawling');
    }
    // Private / loopback hosts only in dev mode or with crawl.allow_private in the host config
    const allowPrivate = this.shared.dev || this.settingsValue.strictTrue('crawl.allow_private');
    const merged = { allow_private: allowPrivate, resolver: this.shared.crawlResolver ?? null, ...options, site_url: siteUrl };
    return new Crawler(this.shared.db, this.indexValue, this.shared.runtime.transport, /** @type {any} */ (merged), this.shared.runtime);
  }

  /**
   * Built-in sources (facts, site index with cross-language search) plus the host's own.
   * @returns {Promise<Source[]>}
   */
  async sources() {
    const router = await this.router();
    return [
      new FactsSource(this.shared.store),
      new IndexSource(this.indexValue, new QueryTranslator(router, this.shared.store)),
      ...this.extraSources,
    ];
  }

  /** Creates or upgrades the tables. */
  install() {
    return new Schema(this.shared.db).migrate();
  }

  /** @returns {Promise<Api>} */
  async api() {
    const chat = await this.chat();
    const runtime = this.shared.runtime;
    return new Api(this.settingsValue, chat, await this.router(), {
      version: VERSION,
      dev: this.shared.dev,
      widget: () => runtime.resources.bytes('widget/yuzu.js'),
      leads: await this.leadService(chat),
      form: this.leadForm(),
      pack: this.pack(),
      country: async (request) => (await this.country(request)).country,
      log: runtime.log,
      now: runtime.now,
      zones: this.shared.zones,
    });
  }

  /**
   * The admin panel and its JSON API (spec/admin-api.md; package N6's AdminApi). Built the way
   * PHP's Yuzu::admin() builds it: new AdminApi(yuzu, auth, publicApi, path, crawler).
   * @param {{ auth?: Auth, public_api?: string, path?: string, crawler?: Record<string, unknown> }} [options]
   * @returns {Promise<AdminApi>}
   */
  async admin(options = {}) {
    let path = '/' + phpTrim(phpString(options.path ?? this.shared.adminPath), '/') + '/';
    path = path === '//' ? '/' : path;
    const auth = options.auth ?? this.shared.admin.auth ?? new PasswordAuth(this.shared.store, this.shared.crypto, path, this.shared.runtime);
    return new AdminApi(this, auth, phpString(options.public_api ?? this.shared.publicPath), path, options.crawler ?? this.shared.admin.crawler ?? {});
  }

  /**
   * The chain as configured (settings "chain", else the catalog default), before keys and the free-only guard.
   * @returns {unknown[]}
   */
  chain() {
    const chain = this.settingsValue.get('chain', []);
    const list = Array.isArray(chain) ? chain : isPlainObject(chain) ? Object.values(/** @type {object} */ (chain)) : [];
    return list.length > 0 ? list : /** @type {unknown[]} */ (this.shared.catalog.defaultChain());
  }

  transport() {
    return this.shared.runtime.transport;
  }

  runtime() {
    return this.shared.runtime;
  }

  dev() {
    return this.shared.dev;
  }

  /** @returns {Promise<ChatService>} */
  async chat() {
    const router = await this.router();
    return new ChatService(
      this.settingsValue,
      this.shared.store,
      router,
      new KnowledgeBase(await this.sources()),
      new PromptBuilder(this.settingsValue, this.shared.promptText, this.pack(), { now: this.shared.runtime.now, zones: this.shared.zones }),
      this.shared.crypto,
      this.leads(),
    );
  }

  /**
   * The AI router: chain entries in this mode's order, the budget gate and the free-only guard.
   * @returns {Promise<Router>}
   */
  async router() {
    if (this.routerValue === null) {
      const limits = this.settingsValue.get('limits', {});
      await this.legacyAllowPaidNotice();
      const entries = await this.chainEntries();
      this.routerValue ??= new Router(entries, this.shared.store, /** @type {any} */ (isPlainObject(limits) ? limits : {}), this.budget(), this.aiMode(), {
        now: this.shared.runtime.now,
        log: this.shared.runtime.log,
      });
    }
    return this.routerValue;
  }

  /**
   * Every usable chain entry (free and paid), in chain order, before the mode is applied. Not
   * cached: reflects the settings at the time of the call.
   * @returns {Promise<ChainEntry[]>}
   */
  async chainEntries() {
    /** @type {string[]} */
    const skipped = [];
    this.skipped = skipped;
    if (this.shared.providers !== null) {
      return this.shared.providers.map((p) => (p instanceof ChainEntry ? p : new ChainEntry(p)));
    }
    const s = this.settingsValue;
    const chain = this.chain();
    const credentials = await s.credentials(this.shared.catalog.providerFields());
    const entries = await this.shared.catalog.entries(chain, credentials, this.shared.runtime.transport, {
      plans: /** @type {any} */ (objectOrEmpty(s.get('ai.plans', {}))),
      prices: /** @type {any} */ (objectOrEmpty(s.get('ai.prices', {}))),
      customSelfHosted: s.strictTrue('ai.custom.self_hosted'),
      customLabel: phpString(s.get('ai.custom.label', '')),
      endpointGuard: this.endpointGuard(),
      livePrices: await this.livePrices(chain, credentials),
      now: this.shared.runtime.now,
    }, skipped);

    // Development without any usable key: two mocks, so the widget and fallback can be tried
    if (this.shared.dev && !this.anyUsable(entries)) {
      entries.push(new ChainEntry(new MockProvider('mock')));
      entries.push(new ChainEntry(new MockProvider('mock-fallback')));
    }
    return entries;
  }

  /**
   * The providers a chat would try, in the order the AI mode gives.
   * @returns {Promise<Provider[]>}
   */
  async providers() {
    return ChainPlanner.order(await this.chainEntries(), this.aiMode(), 'chat').map((e) => e.provider);
  }

  /**
   * Chain entries not used and why (for the admin panel).
   * @returns {Promise<string[]>}
   */
  async skippedProviders() {
    await this.chainEntries();
    return this.skipped;
  }

  /** The effective AI mode (Settings.aiMode()). */
  aiMode() {
    return this.settingsValue.aiMode();
  }

  /** The monthly budget: the Router's gate for paid calls, and its status for the panel. */
  budget() {
    if (this.budgetValue === null) {
      const runtime = this.shared.runtime;
      const mailer = new BudgetMailer(this.settingsValue, this.shared.mailer, this.shared.mailFrom, runtime.log);
      this.budgetValue = new Budget(this.shared.db, this.settingsValue, mailer, { now: runtime.now, log: runtime.log });
    }
    return this.budgetValue;
  }

  /** Model lists from the providers (cached), with prices where they publish them. */
  modelLister() {
    const runtime = this.shared.runtime;
    this.listerValue ??= new ModelLister(this.shared.catalog, runtime.transport, this.shared.store, this.endpointGuard(), { now: runtime.now, log: runtime.log });
    return this.listerValue;
  }

  /** The custom endpoint's address check (runtime-aware, spec 5.4). */
  endpointGuard() {
    this.guardValue ??= EndpointGuard.forRuntime(this.shared.runtime, this.settingsValue.strictTrue('ai.custom.allow_private'), this.shared.dev);
    return this.guardValue;
  }

  /**
   * The visitor's country for this request and where it came from. Used once for routing and
   * dropped: never stored or sent on.
   * @param {YuzuRequest} request
   * @returns {Promise<{ country: string|null, source: string }>}
   */
  country(request) {
    return Geo.resolve(request, this.settingsValue, this.shared.country, this.shared.runtime.log);
  }

  /** Where the country can come from without looking at a request: host, cloudflare or none. */
  geoSource() {
    return Geo.source(this.settingsValue, this.shared.country);
  }

  /**
   * Provider names that can be tried in the current mode, for the privacy text.
   * @returns {Promise<string[]>}
   */
  async enabledProviderLabels() {
    /** @type {string[]} */
    const labels = [];
    for (const entry of ChainPlanner.order(await this.chainEntries(), this.aiMode(), 'chat')) {
      const name = entry.provider.provider();
      const info = /** @type {Record<string, unknown>|null} */ (this.shared.catalog.provider(name));
      let label = phpString(info !== null && info !== undefined && info.label !== undefined ? info.label : name);
      if (name === 'custom') {
        const custom = phpTrim(phpString(this.settingsValue.get('ai.custom.label', '')));
        label = custom !== '' ? custom : label;
      }
      if (label !== '' && !labels.includes(label)) {
        labels.push(label);
      }
    }
    return labels;
  }

  /** @param {Source} source */
  addSource(source) {
    this.extraSources.push(source);
  }

  /**
   * Deletes chats, usage rows and leads older than the retention settings (budget sweep first).
   * @returns {Promise<number[]>}
   */
  async cleanup() {
    try {
      // Stale budget holds are settled as spent in full (and the 80% check runs)
      await this.budget().sweep();
    } catch (e) {
      this.shared.runtime.log('error', 'budget sweep failed (' + errorClass(e) + ')');
    }
    const s = this.settingsValue;
    return this.shared.store.cleanup(
      s.int('retention.chat_days', 30),
      s.int('retention.usage_days', 180),
      s.int('retention.lead_days', 365),
      Math.max(1, s.int('limits.total_timeout', 40)) + Budget.STALE_GRACE,
    );
  }

  /** The business-type packs (spec/packs/). */
  packs() {
    return this.shared.packs;
  }

  /**
   * The pack chosen in the settings ("pack"), or the general one.
   * @returns {Record<string, any>}
   */
  pack() {
    return /** @type {Record<string, any>} */ (this.shared.packs.get(phpString(this.settingsValue.get('pack', Packs.DEFAULT))));
  }

  /** Leads (encrypted at rest). */
  leads() {
    return new LeadStore(this.shared.db, this.shared.crypto, { now: this.shared.runtime.now });
  }

  leadForm() {
    return new LeadForm(this.settingsValue, this.pack());
  }

  /** Working hours from the "hours" settings. */
  hours() {
    return new Hours(hoursConfig(this.settingsValue.get('hours', {})), { now: this.shared.runtime.now, zones: this.shared.zones ?? undefined });
  }

  /** Lead notifications: email, webhook and the host's onLead callback. */
  notifier() {
    const runtime = this.shared.runtime;
    return new Notifier(this.settingsValue, this.shared.crypto, runtime.transport, this.leadForm(), {
      mailer: this.shared.mailer,
      onLead: this.shared.onLead ?? undefined,
      resolver: this.shared.webhookResolver ?? ((host) => runtime.resolve(host)),
      webhookKey: () => this.webhookKey().get(),
      now: runtime.now,
      randomBytes: runtime.randomBytes,
      log: runtime.log,
      capabilities: runtime.capabilities,
    }, this.shared.mailFrom);
  }

  /** The webhook signing key: a stored random key once regenerated, else the derived one. */
  webhookKey() {
    return new WebhookKey(this.shared.store, this.shared.crypto, { randomBytes: this.shared.runtime.randomBytes });
  }

  /**
   * POST /lead, /handoff, /forget and /consent.
   * @param {ChatService|null} [chat]
   * @returns {Promise<LeadService>}
   */
  async leadService(chat = null) {
    const runtime = this.shared.runtime;
    return new LeadService(
      this.settingsValue,
      this.shared.store,
      this.leads(),
      this.leadForm(),
      this.notifier(),
      await this.router(),
      this.shared.crypto,
      this.hours(),
      chat ?? (await this.chat()),
      { now: runtime.now, log: runtime.log },
    );
  }

  settings() {
    return this.settingsValue;
  }

  store() {
    return this.shared.store;
  }

  catalog() {
    return this.shared.catalog;
  }

  crypto() {
    return this.shared.crypto;
  }

  /** The valid time-zone names (resources/timezones.json), for Hours and the admin settings. */
  zones() {
    return this.shared.zones;
  }

  /**
   * Cached live prices for the chain's providers with credentials; read from the model-list
   * cache only, never the network.
   * @private
   * @param {unknown[]} chain
   * @param {Record<string, Record<string, string>>} credentials
   */
  async livePrices(chain, credentials) {
    /** @type {Record<string, { input: number, output: number }>} */
    const live = {};
    /** @type {Set<string>} */
    const seen = new Set();
    for (const entry of chain) {
      const name = isPlainObject(entry) ? phpString(/** @type {Record<string, unknown>} */ (entry).provider ?? '') : '';
      if (name === '' || seen.has(name) || !Object.hasOwn(credentials, name)) {
        continue;
      }
      seen.add(name);
      try {
        const prices = await this.modelLister().livePrices(name, credentials[name]);
        for (const [slot, price] of Object.entries(prices)) {
          if (!Object.hasOwn(live, slot)) {
            live[slot] = price;
          }
        }
      } catch {
        // No live price: the catalog or owner price is used, or the entry is skipped
      }
    }
    return live;
  }

  /**
   * @private
   * @param {ChainEntry[]} entries
   */
  anyUsable(entries) {
    const mode = this.aiMode();
    return entries.some((e) => (e.billing === 'free' ? e.restrictedRegions.length === 0 : mode !== 'free_only'));
  }

  /**
   * allow_paid: true is replaced by ai.mode and does nothing on its own: say so once (a month).
   * @private
   */
  async legacyAllowPaidNotice() {
    if (this.settingsValue.get('allow_paid') !== true) {
      return;
    }
    try {
      if ((await this.shared.store.state('notice:allow_paid')) === null) {
        this.shared.runtime.log('warn', 'allow_paid is replaced by ai.mode; see docs/configuration.md');
        await this.shared.store.setState('notice:allow_paid', '1', 30 * 86400);
      }
    } catch {
      // A notice must never break a chat
    }
  }
}

/**
 * @param {unknown} x
 * @returns {Record<string, unknown>}
 */
function objectOrEmpty(x) {
  return isPlainObject(x) ? /** @type {Record<string, unknown>} */ (x) : {};
}

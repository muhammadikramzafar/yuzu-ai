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
export const VERSION: "0.3.0";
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
    static VERSION: string;
    /**
     * Builds a request scope: reads the settings once.
     * @param {Shared} shared
     * @returns {Promise<Yuzu>}
     */
    static create(shared: Shared): Promise<Yuzu>;
    /**
     * Internal: use Yuzu.create() (or app.scope()).
     * @param {Shared} shared
     * @param {Settings} settings
     */
    constructor(shared: Shared, settings: Settings);
    /** @private */ private shared;
    /** @private */ private settingsValue;
    /** @private @type {Source[]} */ private extraSources;
    /** @private @type {string[]} */ private skipped;
    /** @private @type {Router|null} */ private routerValue;
    /** @private @type {Budget|null} */ private budgetValue;
    /** @private @type {EndpointGuard|null} */ private guardValue;
    /** @private @type {ModelLister|null} */ private listerValue;
    /** @private */
    private indexValue;
    /** The searchable site knowledge (crawled pages and pages a platform adds itself). */
    index(): Index;
    /**
     * The site crawler. Call start() once, then step() until it reports done.
     * @param {Record<string, unknown>} [options] see Crawler; site_url defaults to the site.url setting
     * @returns {Crawler}
     */
    crawler(options?: Record<string, unknown>): Crawler;
    /**
     * Built-in sources (facts, site index with cross-language search) plus the host's own.
     * @returns {Promise<Source[]>}
     */
    sources(): Promise<Source[]>;
    /** Creates or upgrades the tables. */
    install(): Promise<number>;
    /** @returns {Promise<Api>} */
    api(): Promise<Api>;
    /**
     * The admin panel and its JSON API (spec/admin-api.md; package N6's AdminApi). Built the way
     * PHP's Yuzu::admin() builds it: new AdminApi(yuzu, auth, publicApi, path, crawler).
     * @param {{ auth?: Auth, public_api?: string, path?: string, crawler?: Record<string, unknown> }} [options]
     * @returns {Promise<AdminApi>}
     */
    admin(options?: {
        auth?: Auth;
        public_api?: string;
        path?: string;
        crawler?: Record<string, unknown>;
    }): Promise<AdminApi>;
    /**
     * The chain as configured (settings "chain", else the catalog default), before keys and the free-only guard.
     * @returns {unknown[]}
     */
    chain(): unknown[];
    transport(): import("./http/transport.js").Transport;
    runtime(): import("./runtime/runtime.js").Runtime;
    dev(): boolean;
    /** @returns {Promise<ChatService>} */
    chat(): Promise<ChatService>;
    /**
     * The AI router: chain entries in this mode's order, the budget gate and the free-only guard.
     * @returns {Promise<Router>}
     */
    router(): Promise<Router>;
    /**
     * Every usable chain entry (free and paid), in chain order, before the mode is applied. Not
     * cached: reflects the settings at the time of the call.
     * @returns {Promise<ChainEntry[]>}
     */
    chainEntries(): Promise<ChainEntry[]>;
    /**
     * The providers a chat would try, in the order the AI mode gives.
     * @returns {Promise<Provider[]>}
     */
    providers(): Promise<Provider[]>;
    /**
     * Chain entries not used and why (for the admin panel).
     * @returns {Promise<string[]>}
     */
    skippedProviders(): Promise<string[]>;
    /** The effective AI mode (Settings.aiMode()). */
    aiMode(): string;
    /** The monthly budget: the Router's gate for paid calls, and its status for the panel. */
    budget(): Budget;
    /** Model lists from the providers (cached), with prices where they publish them. */
    modelLister(): ModelLister;
    /** The custom endpoint's address check (runtime-aware, spec 5.4). */
    endpointGuard(): EndpointGuard;
    /**
     * The visitor's country for this request and where it came from. Used once for routing and
     * dropped: never stored or sent on.
     * @param {YuzuRequest} request
     * @returns {Promise<{ country: string|null, source: string }>}
     */
    country(request: YuzuRequest): Promise<{
        country: string | null;
        source: string;
    }>;
    /** Where the country can come from without looking at a request: host, cloudflare or none. */
    geoSource(): import("./ai/geo.js").GeoSource;
    /**
     * Provider names that can be tried in the current mode, for the privacy text.
     * @returns {Promise<string[]>}
     */
    enabledProviderLabels(): Promise<string[]>;
    /** @param {Source} source */
    addSource(source: Source): void;
    /**
     * Deletes chats, usage rows and leads older than the retention settings (budget sweep first).
     * @returns {Promise<number[]>}
     */
    cleanup(): Promise<number[]>;
    /** The business-type packs (spec/packs/). */
    packs(): Packs;
    /**
     * The pack chosen in the settings ("pack"), or the general one.
     * @returns {Record<string, any>}
     */
    pack(): Record<string, any>;
    /** Leads (encrypted at rest). */
    leads(): LeadStore;
    leadForm(): LeadForm;
    /** Working hours from the "hours" settings. */
    hours(): Hours;
    /** Lead notifications: email, webhook and the host's onLead callback. */
    notifier(): Notifier;
    /** The webhook signing key: a stored random key once regenerated, else the derived one. */
    webhookKey(): WebhookKey;
    /**
     * POST /lead, /handoff, /forget and /consent.
     * @param {ChatService|null} [chat]
     * @returns {Promise<LeadService>}
     */
    leadService(chat?: ChatService | null): Promise<LeadService>;
    settings(): Settings;
    store(): import("./store/store.js").Store;
    catalog(): import("./providers/catalog.js").Catalog;
    crypto(): import("./support/crypto.js").Crypto;
    /** The valid time-zone names (resources/timezones.json), for Hours and the admin settings. */
    zones(): Set<string> | null;
    /**
     * Cached live prices for the chain's providers with credentials; read from the model-list
     * cache only, never the network.
     * @private
     * @param {unknown[]} chain
     * @param {Record<string, Record<string, string>>} credentials
     */
    private livePrices;
    /**
     * @private
     * @param {ChainEntry[]} entries
     */
    private anyUsable;
    /**
     * allow_paid: true is replaced by ai.mode and does nothing on its own: say so once (a month).
     * @private
     */
    private legacyAllowPaidNotice;
}
export type Runtime = import("./runtime/runtime.js").Runtime;
export type Database = import("./store/database.js").Database;
export type Store = import("./store/store.js").Store;
export type Crypto = import("./support/crypto.js").Crypto;
export type Catalog = import("./providers/catalog.js").Catalog;
export type Provider = import("./providers/provider.js").Provider;
export type Source = import("./knowledge/source.js").Source;
export type YuzuRequest = import("./http/request.js").YuzuRequest;
export type Auth = import("./admin/auth.js").Auth;
export type Mailer = (to: string, subject: string, body: string, headers: Record<string, string>) => Promise<boolean> | boolean;
/**
 * Everything a scope shares with the app (built once by createYuzu()).
 */
export type Shared = {
    runtime: Runtime;
    db: Database;
    store: Store;
    crypto: Crypto;
    catalog: Catalog;
    packs: Packs;
    promptText: string | null;
    zones: Set<string> | null;
    dev: boolean;
    /**
     * host config
     */
    config: Record<string, unknown>;
    /**
     * host keys
     */
    keys: Record<string, Record<string, string>>;
    sources: Source[];
    providers: (Provider | ChainEntry)[] | null;
    mailer: Mailer | null;
    mailFrom: string | null;
    onLead: ((lead: Record<string, unknown>) => unknown) | null;
    country: ((request: YuzuRequest) => Promise<string | null> | string | null) | null;
    webhookResolver: ((host: string) => string[] | Promise<string[]>) | null;
    crawlResolver: ((host: string) => string[] | Promise<string[]>) | null;
    publicPath: string;
    adminPath: string;
    admin: {
        auth?: Auth;
        crawler?: Record<string, unknown>;
    };
};
import { Index } from './knowledge/index.js';
import { Crawler } from './crawl/crawler.js';
import { Api } from './http/api.js';
import { AdminApi } from './admin/admin-api.js';
import { ChatService } from './chat/chat-service.js';
import { Router } from './ai/router.js';
import { ChainEntry } from './ai/chain-entry.js';
import { Budget } from './ai/budget.js';
import { ModelLister } from './providers/model-lister.js';
import { EndpointGuard } from './providers/endpoint-guard.js';
import { Packs } from './packs/packs.js';
import { LeadStore } from './leads/lead-store.js';
import { LeadForm } from './leads/lead-form.js';
import { Hours } from './support/hours.js';
import { Notifier } from './leads/notifier.js';
import { WebhookKey } from './leads/webhook-key.js';
import { LeadService } from './leads/lead-service.js';
import { Settings } from './config/settings.js';

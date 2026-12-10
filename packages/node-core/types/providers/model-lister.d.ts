export class ModelLister {
    static TIMEOUT: number;
    static MAX_BYTES: number;
    static MAX_ITEMS: number;
    static CACHE_SECONDS: number;
    /** @type {readonly string[]} */
    static FORMATS: readonly string[];
    /**
     * "models:<provider>", plus a short hash of the address fields (account, endpoint, base_url)
     * when the provider has any, so a changed address doesn't show an old list. Never derived from
     * the key.
     * @param {string} provider
     * @param {Record<string, string>} creds
     * @returns {Promise<string>}
     */
    static cacheKey(provider: string, creds: Record<string, string>): Promise<string>;
    /**
     * @param {Catalog} catalog
     * @param {Transport} transport
     * @param {ListerStore} store
     * @param {EndpointGuard} guard
     * @param {{ now?: () => number, log?: (level: 'error'|'warn'|'info', message: string) => void }} [options]
     *   runtime.now (epoch ms) and runtime.log
     */
    constructor(catalog: Catalog, transport: Transport, store: ListerStore, guard: EndpointGuard, options?: {
        now?: () => number;
        log?: (level: "error" | "warn" | "info", message: string) => void;
    });
    /** @private @readonly */ private readonly catalog;
    /** @private @readonly */ private readonly transport;
    /** @private @readonly */ private readonly store;
    /** @private @readonly */ private readonly guard;
    /** @private @readonly */ private readonly now;
    /** @private @readonly */ private readonly logger;
    /**
     * @param {string} provider
     * @param {Record<string, unknown>} credentials this provider's fields (key, account, endpoint, base_url)
     * @param {boolean} [refresh]
     * @returns {Promise<ModelList>}
     */
    list(provider: string, credentials: Record<string, unknown>, refresh?: boolean): Promise<ModelList>;
    /**
     * Live prices from the cached provider list (OpenRouter, Hugging Face), for Catalog.entries()'s
     * livePrices option. Never calls the network.
     * @param {string} provider
     * @param {Record<string, unknown>} [credentials]
     * @returns {Promise<Record<string, { input: number, output: number }>>} slot => price
     */
    livePrices(provider: string, credentials?: Record<string, unknown>): Promise<Record<string, {
        input: number;
        output: number;
    }>>;
    /**
     * The catalog's own models for a provider, in catalog order.
     * @param {string} provider
     * @returns {ModelItem[]}
     */
    catalogItems(provider: string): ModelItem[];
    /**
     * @private
     * @param {string} provider
     * @param {string} format
     * @param {Record<string, any>} json
     * @returns {ModelItem[]|null}
     */
    private parse;
    /**
     * @private
     * @param {string} key
     * @returns {Promise<{ items: Record<string, unknown>[], fetched_at: string|null }|null>}
     */
    private cached;
    /**
     * @private
     * @param {string} provider
     * @param {string} status
     * @param {string} detail
     * @param {Record<string, string>} creds
     */
    private log;
}
export type Transport = import("../http/transport.js").Transport;
export type OutResponse = import("../http/transport.js").OutResponse;
export type ModelItem = {
    id: string;
    label: string;
    price: {
        input: number;
        output: number;
    } | null;
    price_source: "catalog" | "provider" | null;
};
export type ModelList = {
    ok: boolean;
    source: "provider" | "catalog";
    /**
     * ok, or why the provider list wasn't used: no_key, no_list, endpoint,
     * unknown_provider, auth, not_found, rate_limited, billing, server_error, bad_request, timeout,
     * network, malformed
     */
    status: string;
    items: ModelItem[];
    fetched_at: string | null;
};
/**
 * The Store methods the lister uses.
 */
export type ListerStore = {
    state: (name: string) => Promise<string | null>;
    setState: (name: string, value: string, ttlSeconds: number) => Promise<void>;
};
import { Catalog } from './catalog.js';
import { EndpointGuard } from './endpoint-guard.js';

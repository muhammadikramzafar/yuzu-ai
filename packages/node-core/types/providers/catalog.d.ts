/**
 * is_array() for decoded JSON: arrays and objects.
 * @param {unknown} x
 * @returns {x is Record<string, any>}
 */
export function isArr(x: unknown): x is Record<string, any>;
/**
 * PHP's (array) cast, as a list of values: null → [], array → itself, object → its values,
 * scalar → [scalar].
 * @param {unknown} x
 * @returns {unknown[]}
 */
export function phpArray(x: unknown): unknown[];
/**
 * foreach ((array) $x as $k => $v) with string keys.
 * @param {unknown} x
 * @returns {[string, unknown][]}
 */
export function phpEntries(x: unknown): [string, unknown][];
/**
 * $x['a']['b'] ?? undefined, on decoded JSON (arrays and objects; own keys only).
 * @param {unknown} x
 * @param {...(string|number)} keys
 * @returns {any}
 */
export function dig(x: unknown, ...keys: (string | number)[]): any;
export class Catalog {
    /** @type {readonly string[]} */
    static BILLING: readonly string[];
    /** @type {readonly string[]} */
    static TYPES: readonly string[];
    /**
     * Model ids accepted in a chain, from provider lists and in requests:
     * '/^[A-Za-z0-9._:\/@\-]{1,120}$/' (PCRE's `$` also matches before a final "\n").
     */
    static MODEL_ID: RegExp;
    /** Highest price (USD per 1M tokens) accepted from the owner or a provider list. */
    static MAX_PRICE: number;
    /**
     * Region names used in providers.json "restricted_regions", as ISO 3166-1 alpha-2 codes
     * (spec/v0.2.md 4.1). Two-letter entries in the file are used as they are.
     * @type {Readonly<Record<string, readonly string[]>>}
     */
    static REGION_GROUPS: Readonly<Record<string, readonly string[]>>;
    /**
     * The bundled catalog (resources/providers.json), parsed once per resources object.
     * @param {Resources} resources runtime.resources
     * @returns {Promise<Catalog>}
     */
    static load(resources: Resources): Promise<Catalog>;
    /**
     * A {input, output} price as two floats, or null unless both are finite numbers 0–1000
     * (numeric strings accepted, as provider lists send them).
     * @param {unknown} price
     * @returns {[number, number]|null}
     */
    static readPrice(price: unknown): [number, number] | null;
    /**
     * preg_match('/' . str_replace('/', '\/', $pattern) . '/', $value) === 1 for a non-empty value:
     * no /u, so the value is matched as bytes; an invalid pattern never matches.
     * @param {string} pattern
     * @param {string} value
     * @returns {boolean}
     */
    static matches(pattern: string, value: string): boolean;
    /**
     * @param {unknown} data the parsed providers.json (the `catalog` option); deep-copied and frozen
     * @throws {Error} when it has no "providers" object
     */
    constructor(data: unknown);
    /** @private @readonly @type {Record<string, any>} */
    private readonly data;
    /** @returns {Record<string, Record<string, any>>} */
    providers(): Record<string, Record<string, any>>;
    /**
     * @param {string} name
     * @returns {Record<string, any>|null}
     */
    provider(name: string): Record<string, any> | null;
    /**
     * @param {string} provider
     * @param {string} model
     * @returns {Record<string, any>|null}
     */
    model(provider: string, model: string): Record<string, any> | null;
    /** @returns {{ provider: string, model: string }[]} */
    defaultChain(): {
        provider: string;
        model: string;
    }[];
    /**
     * When the catalog prices were checked, e.g. "2026-12-08" (null in a v1 file).
     * @returns {string|null}
     */
    pricesChecked(): string | null;
    /** @returns {string} */
    pricesNote(): string;
    /**
     * Billing class of a provider (default: free when "free" is true, else paid); null for an
     * unknown provider. An unknown class can never mean free.
     * @param {string} provider
     * @returns {string|null}
     */
    billing(provider: string): string | null;
    /**
     * Credential fields per provider, for Settings.credentials().
     * @returns {Record<string, string[]>}
     */
    providerFields(): Record<string, string[]>;
    /**
     * @param {string} provider
     * @returns {string[]} credential fields that may stay empty
     */
    optionalFields(provider: string): string[];
    /**
     * True when every required credential field has a value ("set up", spec/v0.2.md 1.2).
     * @param {string} provider
     * @param {Record<string, unknown>} credentials field => value for this provider
     * @returns {boolean}
     */
    isSetUp(provider: string, credentials: Record<string, unknown>): boolean;
    /**
     * Two-letter codes where this provider's free plan may not be used (expanded from
     * "restricted_regions"); empty for none.
     * @param {string} provider
     * @returns {string[]}
     */
    restrictedRegions(provider: string): string[];
    /**
     * The v0.1 free-only guard. True when this provider + model is known to be free.
     * @param {string} provider
     * @param {string} model
     * @param {unknown} [extra] request extras; null = the catalog's own
     * @returns {boolean}
     */
    isFree(provider: string, model: string, extra?: unknown): boolean;
    /**
     * 'free' | 'paid' | 'refused' for this slot under the owner's plans (spec/v0.2.md 1.4).
     * An unknown model on a paid provider is paid; on a free-only plan it is refused.
     * @param {string} provider
     * @param {string} model
     * @param {Record<string, unknown>|Map<string, unknown>} plans provider => 'free'|'paid' (ai.plans); missing = free
     * @param {boolean} [customSelfHosted]
     * @param {unknown} [extra] request extras; null = the catalog's own
     * @returns {Classification}
     */
    classify(provider: string, model: string, plans: Record<string, unknown> | Map<string, unknown>, customSelfHosted?: boolean, extra?: unknown): Classification;
    /**
     * Price to use for a slot, or null when none is known. Order: owner override (ai.prices, 0 to
     * 1000, 0 allowed), provider list (live), catalog. A provider-list or catalog price of {0, 0}
     * doesn't count: the next source is tried.
     * @param {string} provider
     * @param {string} model
     * @param {Record<string, unknown>|Map<string, unknown>} ownerPrices "provider:model" => {input, output}
     * @param {unknown} [live] {input, output} from the provider's model list
     * @returns {Price|null}
     */
    price(provider: string, model: string, ownerPrices: Record<string, unknown> | Map<string, unknown>, live?: unknown): Price | null;
    /**
     * The provider's base URL with its credentials filled in, or a skip reason. The custom base
     * URL must pass the guard; without one it is refused.
     * @param {string} provider
     * @param {Record<string, unknown>} creds
     * @param {EndpointGuard|null} [guard]
     * @returns {Promise<{ url: string|null, reason: string|null }>}
     */
    baseUrl(provider: string, creds: Record<string, unknown>, guard?: EndpointGuard | null): Promise<{
        url: string | null;
        reason: string | null;
    }>;
    /**
     * Builds every usable chain entry (free and paid), in chain order (spec/v0.2.md 1.4). Paid
     * entries are built even in free_only mode so the panel can show them; the Router drops them.
     * @param {readonly unknown[]} chain ai.chain: {provider, model, enabled?}
     * @param {Record<string, unknown>|Map<string, unknown>} credentials provider => {field => value}
     * @param {Transport} transport
     * @param {EntriesOptions} [options]
     * @param {string[]} [skipped] filled with "slot: reason"
     * @returns {Promise<ChainEntry[]>}
     */
    entries(chain: readonly unknown[], credentials: Record<string, unknown> | Map<string, unknown>, transport: Transport, options?: EntriesOptions, skipped?: string[]): Promise<ChainEntry[]>;
    /**
     * v0.1 compatibility: entries() (all plans free, no owner prices, no custom endpoint) mapped to
     * providers, free entries only when allowPaid is false. Entries with a regional restriction are
     * left out: a bare Provider can't carry it, so only entries() with the Router's geo check may
     * use them.
     * @param {readonly unknown[]} chain
     * @param {Record<string, unknown>|Map<string, unknown>} credentials
     * @param {Transport} transport
     * @param {boolean} allowPaid
     * @param {string[]} [skipped]
     * @param {{ now?: () => number }} [options]
     * @returns {Promise<Provider[]>}
     */
    build(chain: readonly unknown[], credentials: Record<string, unknown> | Map<string, unknown>, transport: Transport, allowPaid: boolean, skipped?: string[], options?: {
        now?: () => number;
    }): Promise<Provider[]>;
    /**
     * v0.1 compatibility.
     * @param {string} provider
     * @param {string} model
     * @param {boolean} allowPaid
     * @param {unknown} [extra]
     * @returns {boolean}
     */
    allowed(provider: string, model: string, allowPaid: boolean, extra?: unknown): boolean;
    /**
     * @private
     * @param {string} name
     * @param {Record<string, any>} p
     * @param {string} type
     * @param {string} baseUrl
     * @param {string} key
     * @param {string} model
     * @param {Transport} transport
     * @param {Record<string, any>} extra
     * @param {string[]} omit
     * @param {'free'|'paid'} billing
     * @param {SendOptions|null} sendOptions
     * @param {string[]} secrets
     * @param {(() => number)|undefined} now
     * @returns {Provider}
     */
    private adapter;
}
export type Transport = import("../http/transport.js").Transport;
export type SendOptions = import("../http/transport.js").SendOptions;
export type Resources = import("../runtime/runtime.js").Resources;
export type Provider = import("./provider.js").Provider;
export type Classification = "free" | "paid" | "refused";
/**
 * One chain slot as stored in `ai.chain`.
 */
export type ChainSlot = {
    provider?: unknown;
    model?: unknown;
    enabled?: unknown;
};
/**
 * Options of entries() (PHP's option keys in camelCase).
 */
export type EntriesOptions = {
    /**
     * provider => 'free'|'paid' (ai.plans); missing = free
     */
    plans?: Record<string, string> | Map<string, string> | undefined;
    /**
     * "provider:model" => {input, output} (ai.prices)
     */
    prices?: Record<string, unknown> | Map<string, unknown> | undefined;
    /**
     * "provider:model" => {input, output} (ModelLister.livePrices)
     */
    livePrices?: Record<string, unknown> | Map<string, unknown> | undefined;
    /**
     * ai.custom.self_hosted (only a real true counts)
     */
    customSelfHosted?: boolean | undefined;
    /**
     * ai.custom.label
     */
    customLabel?: string | undefined;
    /**
     * required for the custom provider
     */
    endpointGuard?: EndpointGuard | null | undefined;
    /**
     * epoch ms, for the adapters' latency (runtime.now)
     */
    now?: (() => number) | undefined;
};
import { Price } from '../ai/price.js';
import { EndpointGuard } from './endpoint-guard.js';
import { ChainEntry } from '../ai/chain-entry.js';

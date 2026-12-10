/** @typedef {(v: unknown) => [unknown, string|null]} Check a value and its error (null = valid) */
export class AiSettingsForm {
    static MAX_BUDGET: number;
    static MAX_PRICES: number;
    static MAX_CHAIN: number;
    static LOCKED: string;
    static PAID_MODES: readonly string[];
    /**
     * A stored USD amount as a number (0 when not a finite number above 0), rounded to 6 places.
     * @param {unknown} v
     * @returns {number}
     */
    static usd(v: unknown): number;
    /**
     * @param {Settings} settings
     * @param {Catalog} catalog
     * @param {Budget|null} [budget]
     * @param {Store|null} [store]
     * @param {{ now?: () => number }} [options] now: clock in epoch ms (runtime.now), for ai_confirmed_at
     */
    constructor(settings: Settings, catalog: Catalog, budget?: Budget | null, store?: Store | null, { now }?: {
        now?: () => number;
    });
    /**
     * The values for GET api/ai (same keys and order as PHP; plans and prices are objects, `{}`
     * when empty).
     * @returns {Record<string, unknown>}
     */
    values(): Record<string, unknown>;
    /**
     * API paths set by the host config (or locked by allow_paid): read-only.
     * @returns {string[]}
     */
    locked(): string[];
    /**
     * Validates the body of PUT api/ai.
     * @param {unknown} input the request body (a plain object, or a Map to keep key order)
     * @returns {[Record<string, unknown>, Record<string, string>]} [api path => clean value, path => error]
     */
    validate(input: unknown): [Record<string, unknown>, Record<string, string>];
    /**
     * True when this change needs "confirm": true (3.4): moving from free_only to a paid mode, or a
     * budget above the confirmed one while a paid mode is (or becomes) active.
     * @param {Record<string, unknown>} clean from validate()
     * @returns {boolean}
     */
    needsConfirmation(clean: Record<string, unknown>): boolean;
    /**
     * Writes the clean values; with `confirm` (and a paid mode) stores the confirmation for the new
     * budget. Moving to free_only clears it. A budget increase (or a confirmation) reopens a
     * stopped month.
     * @param {Record<string, unknown>} clean from validate()
     * @param {boolean} confirm
     * @returns {Promise<void>}
     */
    save(clean: Record<string, unknown>, confirm: boolean): Promise<void>;
    /**
     * Chain rules (2.1): a list of at most 20 {provider, model, enabled?}, known providers, valid
     * model ids, unique slots. Entries that classify as refused are kept with a warning.
     * @param {unknown} chain
     * @returns {ChainCheck}
     */
    validateChain(chain: unknown): ChainCheck;
    /**
     * Providers with billing "plan".
     * @returns {string[]}
     */
    planProviders(): string[];
    #private;
}
export type Budget = import("../ai/budget.js").Budget;
export type Store = import("../store/store.js").Store;
export type ChainItem = {
    provider: string;
    model: string;
    enabled: boolean;
};
export type ChainCheck = {
    chain: ChainItem[];
    errors: Record<string, string>;
    warnings: string[];
};
export type OwnerPrice = {
    input: number;
    output: number;
};
/**
 * a value and its error (null = valid)
 */
export type Check = (v: unknown) => [unknown, string | null];
import { Settings } from '../config/settings.js';
import { Catalog } from '../providers/catalog.js';

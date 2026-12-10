/** @typedef {import('../providers/provider.js').Provider} Provider */
/** @typedef {import('./price.js').Price} Price */
/** One model in the chain, as the Router tries it: the provider plus its billing class, price and region limits. */
export class ChainEntry {
    /**
     * A bare `new ChainEntry(provider)` is a free, unrestricted entry.
     * @param {Provider} provider
     * @param {'free'|'paid'} [billing]
     * @param {Price|null} [price] required for paid entries
     * @param {string[]} [restrictedRegions] ISO 3166-1 alpha-2 codes where the free tier may not be used
     * @param {string} [label] shown in the panel; empty = the slot
     */
    constructor(provider: Provider, billing?: "free" | "paid", price?: Price | null, restrictedRegions?: string[], label?: string);
    /** @readonly */ readonly provider: import("../providers/provider.js").Provider;
    /** @readonly @type {'free'|'paid'} */ readonly billing: "free" | "paid";
    /** @readonly */ readonly price: import("./price.js").Price | null;
    /** @readonly @type {readonly string[]} */ readonly restrictedRegions: readonly string[];
    /** @readonly */ readonly label: string;
    /** @returns {string} */
    slot(): string;
}
export type Provider = import("../providers/provider.js").Provider;
export type Price = import("./price.js").Price;

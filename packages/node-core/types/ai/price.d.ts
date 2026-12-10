/** @typedef {'catalog'|'provider'|'owner'} PriceSource */
/** A model's price in USD per 1 million tokens, input and output. */
export class Price {
    static SOURCES: readonly PriceSource[];
    /** Sanity cap (USD per 1M tokens), far above any real price; keeps micros() in integer range. */
    static MAX: number;
    /**
     * @param {number} input USD per 1M input tokens
     * @param {number} output USD per 1M output tokens
     * @param {PriceSource} source
     * @param {string|null} [checked] when the price was last checked (catalog), e.g. "2026-12-01"
     */
    constructor(input: number, output: number, source: PriceSource, checked?: string | null);
    /** @readonly */ readonly input: number;
    /** @readonly */ readonly output: number;
    /** @readonly */ readonly source: PriceSource;
    /** @readonly */ readonly checked: string | null;
    /**
     * Micro-dollars for `inTokens` input and `outTokens` output tokens: ceil(in × input + out × output)
     * (USD per 1M tokens × tokens = micro-dollars). Prices are taken to 6 decimals and summed as
     * integers (BigInt), so float noise never adds a micro. Throws OverflowError above
     * Number.MAX_SAFE_INTEGER (PHP: OverflowException on int overflow).
     * @param {number} inTokens
     * @param {number} outTokens
     * @returns {number}
     */
    micros(inTokens: number, outTokens: number): number;
}
export type PriceSource = "catalog" | "provider" | "owner";

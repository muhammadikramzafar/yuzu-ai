export class Messages {
    /** Every message key, in PHP's order. */
    static keys(): string[];
    /**
     * The message in `lang` ('ar', else English) with `{var}` placeholders replaced, in the order
     * given (PHP's str_replace per variable). An unknown key returns the key itself.
     * @param {string} key
     * @param {string} [lang]
     * @param {Record<string, string|number>} [vars]
     * @returns {string}
     */
    static get(key: string, lang?: string, vars?: Record<string, string | number>): string;
}

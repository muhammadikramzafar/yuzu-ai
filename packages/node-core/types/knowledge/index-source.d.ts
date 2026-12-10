/** @typedef {import('./item.js').Item} Item */
export class IndexSource {
    /**
     * @param {import('./index.js').Index} index
     * @param {import('./query-translator.js').QueryTranslator|null} [translator]
     */
    constructor(index: import("./index.js").Index, translator?: import("./query-translator.js").QueryTranslator | null);
    index: import("./index.js").Index;
    translator: import("./query-translator.js").QueryTranslator | null;
    /**
     * @param {string} query
     * @param {string|null} page
     * @param {string} lang
     * @param {number} limit
     * @returns {Promise<Item[]>}
     */
    search(query: string, page: string | null, lang: string, limit: number): Promise<Item[]>;
    /**
     * @param {string} lang
     * @returns {Promise<boolean>}
     */
    hasPagesIn(lang: string): Promise<boolean>;
}
export type Item = import("./item.js").Item;

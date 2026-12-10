/** @typedef {{ activeFacts(): Promise<Record<string, unknown>[]> }} FactsStore */
export class FactsSource {
    /** @param {FactsStore} store */
    constructor(store: FactsStore);
    /** @type {FactsStore} */
    store: FactsStore;
    /**
     * @param {string} query
     * @param {string|null} page
     * @param {string} lang
     * @param {number} limit
     * @returns {Promise<Item[]>}
     */
    search(query: string, page: string | null, lang: string, limit: number): Promise<Item[]>;
}
export type FactsStore = {
    activeFacts(): Promise<Record<string, unknown>[]>;
};
import { Item } from './item.js';

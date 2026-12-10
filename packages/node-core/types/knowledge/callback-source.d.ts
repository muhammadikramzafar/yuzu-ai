/** @typedef {(query: string, page: string|null, lang: string, limit: number) => unknown} SourceCallback */
export class CallbackSource {
    /** @param {SourceCallback} callback may return a list of Items or a Promise of one */
    constructor(callback: SourceCallback);
    /** @type {SourceCallback} */
    callback: SourceCallback;
    /**
     * @param {string} query
     * @param {string|null} page
     * @param {string} lang
     * @param {number} limit
     * @returns {Promise<Item[]>}
     */
    search(query: string, page: string | null, lang: string, limit: number): Promise<Item[]>;
}
export type SourceCallback = (query: string, page: string | null, lang: string, limit: number) => unknown;
import { Item } from './item.js';

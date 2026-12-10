// @ts-check
/**
 * Port of Knowledge\CallbackSource: lets a host plug in its own data without writing a class:
 * new CallbackSource(async (query, page, lang, limit) => [new Item(...), ...])
 */

import { Item } from './item.js';

/** @typedef {(query: string, page: string|null, lang: string, limit: number) => unknown} SourceCallback */

export class CallbackSource {
  /** @param {SourceCallback} callback may return a list of Items or a Promise of one */
  constructor(callback) {
    /** @type {SourceCallback} */
    this.callback = callback;
  }

  /**
   * @param {string} query
   * @param {string|null} page
   * @param {string} lang
   * @param {number} limit
   * @returns {Promise<Item[]>}
   */
  async search(query, page, lang, limit) {
    const items = await this.callback(query, page, lang, limit);
    return (Array.isArray(items) ? items : []).filter((i) => i instanceof Item);
  }
}

// @ts-check
/**
 * Port of Knowledge\FactsSource: the owner's facts and FAQ entries. "Always" facts go into every
 * prompt; the rest are ranked by word overlap with the question.
 */

import { Item } from './item.js';
import { Tokens } from './tokens.js';
import { phpBool, phpString } from '../support/php.js';

/** @typedef {{ activeFacts(): Promise<Record<string, unknown>[]> }} FactsStore */

export class FactsSource {
  /** @param {FactsStore} store */
  constructor(store) {
    /** @type {FactsStore} */
    this.store = store;
  }

  /**
   * @param {string} query
   * @param {string|null} page
   * @param {string} lang
   * @param {number} limit
   * @returns {Promise<Item[]>}
   */
  async search(query, page, lang, limit) {
    const words = Tokens.of(query);
    /** @type {Item[]} */
    const items = [];
    for (const f of await this.store.activeFacts()) {
      const always = phpBool(f.always_include);
      const score = Tokens.overlap(words, Tokens.of(phpString(f.topic) + ' ' + phpString(f.fact)));
      if (!always && score <= 0) {
        continue;
      }
      const url = f.url !== null && f.url !== undefined && f.url !== '' ? phpString(f.url) : null;
      items.push(new Item(phpString(f.topic), phpString(f.fact), url, score + (always ? 0.5 : 0), always, !always));
    }
    items.sort((a, b) => (a.score === b.score ? 0 : b.score > a.score ? 1 : -1));
    return items.slice(0, Math.max(limit, items.filter((i) => i.always).length));
  }
}

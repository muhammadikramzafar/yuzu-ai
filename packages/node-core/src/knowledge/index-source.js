// @ts-check
/**
 * Port of Knowledge\IndexSource: searches the site index (crawled pages). When the question is in
 * one language and the pages are mostly in the other, and the direct search finds little, the
 * question is translated and searched again.
 */

import { Text } from '../support/text.js';
import { asciiLower } from '../support/php.js';

/** Below this best score the direct search counts as "found little". */
const GOOD_ENOUGH = 0.6;

/** @typedef {import('./item.js').Item} Item */

export class IndexSource {
  /**
   * @param {import('./index.js').Index} index
   * @param {import('./query-translator.js').QueryTranslator|null} [translator]
   */
  constructor(index, translator = null) {
    this.index = index;
    this.translator = translator;
  }

  /**
   * @param {string} query
   * @param {string|null} page
   * @param {string} lang
   * @param {number} limit
   * @returns {Promise<Item[]>}
   */
  async search(query, page, lang, limit) {
    let items = await this.index.search(query, limit);
    const best = items.length > 0 ? items[0].score : 0.0;
    if (this.translator === null || best >= GOOD_ENOUGH) {
      return items;
    }
    const queryLang = Text.isArabic(query) ? 'ar' : 'en';
    const other = queryLang === 'ar' ? 'en' : 'ar';
    if (!(await this.hasPagesIn(other))) {
      return items;
    }
    const translated = await this.translator.translate(query, other);
    if (translated === null) {
      return items;
    }
    const seen = new Set(items.map((i) => i.url + '\n' + i.text));
    for (const item of await this.index.search(translated, limit)) {
      const key = item.url + '\n' + item.text;
      if (!seen.has(key)) {
        seen.add(key);
        items.push(item);
      }
    }
    items.sort((a, b) => (a.score === b.score ? 0 : b.score > a.score ? 1 : -1));
    items = items.slice(0, limit);
    return items;
  }

  /**
   * @param {string} lang
   * @returns {Promise<boolean>}
   */
  async hasPagesIn(lang) {
    for (const [code, count] of Object.entries((await this.index.stats()).languages)) {
      const c = asciiLower(code).slice(0, 2);
      // Pages without a lang attribute are most often English
      if (count > 0 && (c === lang || (c === '' && lang === 'en'))) {
        return true;
      }
    }
    return false;
  }
}

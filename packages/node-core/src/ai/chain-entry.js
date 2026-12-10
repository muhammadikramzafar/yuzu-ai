// @ts-check
/** Port of Ai\ChainEntry. */

import { InvalidArgumentError } from '../support/errors.js';
import { asciiUpper, phpTrim } from '../support/php.js';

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
  constructor(provider, billing = 'free', price = null, restrictedRegions = [], label = '') {
    if (billing !== 'free' && billing !== 'paid') {
      throw new InvalidArgumentError('Yuzu: billing must be free or paid');
    }
    // A paid entry is never built without a price: the budget hold is computed from it.
    if (billing === 'paid' && price === null) {
      throw new InvalidArgumentError('Yuzu: a paid chain entry needs a price');
    }
    /** @type {string[]} */
    const regions = [];
    for (const raw of restrictedRegions) {
      const code = typeof raw === 'string' ? asciiUpper(phpTrim(raw)) : '';
      if (!/^[A-Z]{2}$/.test(code)) {
        throw new InvalidArgumentError('Yuzu: restricted regions must be two-letter country codes');
      }
      if (!regions.includes(code)) {
        regions.push(code);
      }
    }
    const trimmed = phpTrim(label);
    /** @readonly */ this.provider = provider;
    /** @readonly @type {'free'|'paid'} */ this.billing = billing;
    /** @readonly */ this.price = price;
    /** @readonly @type {readonly string[]} */ this.restrictedRegions = Object.freeze(regions);
    /** @readonly */ this.label = trimmed !== '' ? trimmed : provider.slot();
    Object.freeze(this);
  }

  /** @returns {string} */
  slot() {
    return this.provider.slot();
  }
}

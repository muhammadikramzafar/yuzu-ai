// @ts-check
/** Port of Ai\Hold. */

import { InvalidArgumentError } from '../support/errors.js';

/** Money reserved in the budget for one paid call ({ai_holds} row); settled after the call. */
export class Hold {
  /**
   * @param {number} id positive {ai_holds}.id
   * @param {string} month YYYY-MM
   * @param {number} micros >= 0
   * @param {string} slot
   */
  constructor(id, month, micros, slot) {
    if (!Number.isInteger(id) || id < 1) {
      throw new InvalidArgumentError('Yuzu: hold id must be positive');
    }
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new InvalidArgumentError('Yuzu: hold month must be YYYY-MM');
    }
    if (!Number.isInteger(micros) || micros < 0) {
      throw new InvalidArgumentError('Yuzu: hold amount must be >= 0');
    }
    /** @readonly */ this.id = id;
    /** @readonly */ this.month = month;
    /** @readonly */ this.micros = micros;
    /** @readonly */ this.slot = slot;
    Object.freeze(this);
  }
}
